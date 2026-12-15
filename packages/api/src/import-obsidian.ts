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
  type StoredFieldValue,
} from '@wrenmi/core';
import { FieldValue, MAX_FIELD_NAME, MAX_FIELD_TEXT, valueFitsType } from '@wrenmi/api-contract';
import type { FieldType } from '@wrenmi/db';

import type { DayOneEntryReport, ImportIdFor } from './import-dayone.js';
import type { ImportAttachment, ImportEntry, ImportField, ImportJournal, ImportNotebook, ImportPinItem } from './import-model.js';

const newNoteMarkId = (): string => markdown.newAnchor((n) => randomFillSync(new Uint8Array(n)));

export const OBSIDIAN = 'Obsidian';

export const MARKDOWN = 'Markdown';

export interface VaultFile {
  readonly path: string;
  readonly size: number;
  readonly times: readonly number[];
  readonly bytes?: Uint8Array;
}

export interface Vault {
  readonly files: readonly VaultFile[];
  readonly folders: readonly string[];
}

export interface VaultLeftOut {
  readonly settings: number;
  readonly canvas: number;
  readonly other: number;
  readonly bookmarks: number;
  readonly embeds: number;
}

export interface ObsidianJournal extends ImportJournal {
  readonly reports: ReadonlyMap<string, DayOneEntryReport>;
  readonly leftOut: VaultLeftOut;
}

export function isObsidianVault(vault: Vault): boolean {
  const { files, folders } = withoutRoot(vault).vault;
  return (
    files.some((file) => isNote(file.path)) ||
    folders.some((folder) => folder === '.obsidian') ||
    files.some((file) => file.path.startsWith('.obsidian/'))
  );
}

const PICTURES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  tif: 'image/tiff',
  tiff: 'image/tiff',
};

const AUDIO: Readonly<Record<string, string>> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  webm: 'audio/webm',
};

const OTHER_TYPES: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  csv: 'text/csv',
  txt: 'text/plain',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  zip: 'application/zip',
  epub: 'application/epub+zip',
};

const extensionOf = (path: string): string => /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
const isHidden = (path: string): boolean => path.split('/').some((part) => part.startsWith('.'));
const isNote = (path: string): boolean => !isHidden(path) && (extensionOf(path) === 'md' || extensionOf(path) === 'markdown');
const isAudio = (path: string): boolean => AUDIO[extensionOf(path)] !== undefined;
const isPicture = (path: string): boolean =>
  !isHidden(path) && (PICTURES[extensionOf(path)] !== undefined || isAudio(path));
const folderOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const withoutMd = (path: string): string => path.replace(/\.(md|markdown)$/i, '');
const BOOKMARKS = '.obsidian/bookmarks.json';

function withoutRoot(vault: Vault): { vault: Vault; prefix: string } {
  const tops = new Set([...vault.files.map((f) => f.path), ...vault.folders].map((p) => p.split('/')[0]));
  const [only] = tops;
  if (tops.size !== 1 || only === undefined || only.startsWith('.') || vault.files.some((f) => !f.path.includes('/'))) {
    return { vault, prefix: '' };
  }
  const prefix = `${only}/`;
  return {
    prefix,
    vault: {
      files: vault.files.map((f) => ({ ...f, path: f.path.slice(prefix.length) })),
      folders: vault.folders.filter((f) => f !== only).map((f) => f.slice(prefix.length)),
    },
  };
}

interface WrenmiFrontMatter {
  readonly title: string;
  readonly createdAt?: number;
  readonly updatedAt?: number;
  readonly trashedAt?: number;
  readonly notebook?: readonly string[];
  readonly fields: readonly (readonly [string, StoredFieldValue])[];
}

const EXPORT_KEYS = new Set(['title', 'doc_id', 'created', 'updated', 'trashed', 'notebook', 'attachments', 'fields']);

function wrenmiFrontMatter(text: string): WrenmiFrontMatter | null {
  const block = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text)?.[1];
  if (block === undefined || !/^doc_id: [0-9a-f]{32}$/m.test(block)) return null;
  const line = (key: string): string | undefined => new RegExp(`^${key}: (.+)$`, 'm').exec(block)?.[1]?.trim();
  let title: unknown;
  try {
    title = JSON.parse(line('title') ?? '');
  } catch {
    return null;
  }
  if (typeof title !== 'string' || title.trim() === '') return null;
  const time = (key: string): number | undefined => {
    const value = Date.parse(line(key) ?? '');
    return Number.isFinite(value) ? value : undefined;
  };
  const createdAt = time('created');
  const updatedAt = time('updated');
  const trashedAt = time('trashed');
  const json = (text: string | undefined): unknown => {
    try {
      return text === undefined ? undefined : (JSON.parse(text) as unknown);
    } catch {
      return undefined;
    }
  };
  const place = json(line('notebook'));
  const notebook =
    typeof place === 'string'
      ? place
          .split(' / ')
          .map((part) => part.trim().slice(0, MAX_TITLE))
          .filter((part) => part !== '')
      : [];
  const fields: [string, StoredFieldValue][] = [];
  const lines = block.split(/\r?\n/);
  const start = lines.findIndex((l) => /^fields:[ \t]*$/.test(l));
  for (let i = start + 1; start !== -1 && i < lines.length; i++) {
    const m = /^ {2}("(?:[^"\\]|\\.)*"): (.+)$/.exec(lines[i]!);
    if (m === null) break;
    const name = json(m[1]);
    const value = FieldValue.safeParse(json(m[2]));
    if (typeof name !== 'string' || name.trim() === '' || !value.success) continue;
    fields.push([name.trim().slice(0, MAX_FIELD_NAME), value.data as StoredFieldValue]);
  }
  return {
    title,
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(trashedAt === undefined ? {} : { trashedAt }),
    ...(notebook.length > 0 ? { notebook } : {}),
    fields,
  };
}

function exportedTypeOf(values: readonly StoredFieldValue[]): FieldType {
  const order: FieldType[] = ['yesno', 'number', 'date', 'place', 'weather'];
  return order.find((type) => values.every((v) => valueFitsType(type, v))) ?? 'text';
}

function noteFinder(notes: readonly string[]): (target: string) => string | null {
  const sorted = [...notes].sort((a, b) => a.length - b.length || a.localeCompare(b));
  return (target) => {
    const wanted = withoutMd(target.trim().replace(/^\/+/, '')).toLocaleLowerCase();
    if (wanted === '') return null;
    return (
      sorted.find((path) => {
        const bare = withoutMd(path).toLocaleLowerCase();
        return bare === wanted || bare.endsWith(`/${wanted}`);
      }) ?? null
    );
  };
}

function fileFinder(files: readonly string[]): (target: string, from: string) => string | null {
  const exact = new Map(files.map((path) => [path.toLocaleLowerCase(), path]));
  const sorted = [...files].sort((a, b) => a.length - b.length || a.localeCompare(b));
  return (target, from) => {
    let wanted = target.trim();
    try {
      wanted = decodeURIComponent(wanted);
    } catch { /* ignored */ }
    wanted = wanted.replace(/^\.\//, '').replace(/^\/+/, '');
    if (wanted === '') return null;
    if (wanted.split('/').includes('..')) {
      const parts: string[] = from === '' ? [] : from.split('/');
      for (const part of wanted.split('/')) {
        if (part === '..') {
          if (parts.length === 0) return null;
          parts.pop();
        } else if (part !== '.' && part !== '') {
          parts.push(part);
        }
      }
      return exact.get(parts.join('/').toLocaleLowerCase()) ?? null;
    }
    const near = exact.get((from === '' ? wanted : `${from}/${wanted}`).toLocaleLowerCase());
    if (near !== undefined) return near;
    const top = exact.get(wanted.toLocaleLowerCase());
    if (top !== undefined) return top;
    const lower = wanted.toLocaleLowerCase();
    return sorted.find((path) => path.toLocaleLowerCase().endsWith(`/${lower}`)) ?? null;
  };
}

export function outsideCode(text: string, rewrite: (part: string, line: boolean) => string): string {
  let fenced = false;
  return text
    .split('\n')
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (fenced) return line;
      const parts = line.split(/(`+[^`]*`+)/);
      return parts.map((part, i) => (i % 2 === 1 ? part : rewrite(part, parts.length === 1))).join('');
    })
    .join('\n');
}

function plainWords(content: readonly markdown.InlineNode[]): string {
  return content
    .map((node) => (node.type === 'text' ? node.text : node.type === 'hardBreak' ? ' ' : ''))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

function withSectionAnchors(blocks: readonly markdown.Block[], anchorFor: (index: number) => string): markdown.Block[] {
  let index = 0;
  const visit = (block: markdown.Block): markdown.Block => {
    switch (block.type) {
      case 'heading':
        return { ...block, attrs: { ...block.attrs, anchor: anchorFor(index++) } };
      case 'paragraph':
      case 'codeBlock':
      case 'horizontalRule':
      case 'entryEmbed':
      case 'keptAsWritten':
      case 'mathBlock':
        return block;
      default:
        return { ...block, content: (block.content as readonly markdown.Block[]).map(visit) } as markdown.Block;
    }
  };
  return blocks.map(visit);
}

function headingWords(blocks: readonly markdown.Block[]): string[] {
  const out: string[] = [];
  const visit = (block: markdown.Block): void => {
    if (block.type === 'heading') out.push(plainWords(block.content));
    else if (block.type !== 'paragraph' && block.type !== 'codeBlock' && block.type !== 'horizontalRule' && block.type !== 'entryEmbed' && block.type !== 'keptAsWritten' && block.type !== 'mathBlock') {
      for (const inner of block.content as readonly markdown.Block[]) visit(inner);
    }
  };
  blocks.forEach(visit);
  return out;
}

function mapInline(block: markdown.Block, map: (node: markdown.InlineNode) => markdown.InlineNode): markdown.Block {
  switch (block.type) {
    case 'paragraph':
    case 'heading':
      return { ...block, content: block.content.map(map) } as markdown.Block;
    case 'codeBlock':
    case 'horizontalRule':
    case 'entryEmbed':
    case 'keptAsWritten':
    case 'mathBlock':
      return block;
    default:
      return { ...block, content: (block.content as readonly markdown.Block[]).map((b) => mapInline(b, map)) } as markdown.Block;
  }
}

export function inlineTags(body: string): string[] {
  const out: string[] = [];
  const blank = (m: string): string => m.replace(/[^\n]/g, ' ');
  const readable = body
    .replace(/%%[\s\S]*?%%/g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/<(style|script|pre|textarea)\b[\s\S]*?<\/\1\s*>/gi, blank);
  let fenced = false;
  let html = false;
  for (const line of readable.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    if (html) {
      html = line.trim() !== '';
      continue;
    }
    if (/^ {0,3}<\/?[A-Za-z][\w-]*(?:\s|\/?>|$)/.test(line)) {
      html = true;
      continue;
    }
    const text = line.replace(/(`+)[\s\S]*?\1/g, ' ').replace(/<\/?[A-Za-z][^<>]*>/g, ' ');
    for (const match of text.matchAll(/(?:^|[\s(,])#([\p{L}\p{N}_\-/]+)/gu)) {
      const tag = match[1] as string;
      if (/\p{L}|_/u.test(tag)) out.push(tag);
    }
  }
  return out;
}

function frontMatterTags(value: markdown.FrontMatterValue | undefined): string[] {
  if (value === undefined || value === null) return [];
  const items = typeof value === 'string' ? value.split(/[,\s]+/) : [...value];
  return items.map((t) => t.trim().replace(/^#/, '')).filter((t) => t !== '');
}

function uniqueTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  return tags.filter((tag) => {
    const folded = tag.toLocaleLowerCase();
    if (seen.has(folded)) return false;
    seen.add(folded);
    return true;
  });
}

const TAG_KEYS = new Set(['tags', 'tag']);

function typeOf(values: readonly markdown.FrontMatterValue[]): FieldType {
  const scalars = values.filter((v): v is string => typeof v === 'string');
  if (scalars.length === 0 || scalars.length !== values.filter((v) => v !== null).length) return 'text';
  if (scalars.every((v) => /^(true|false)$/i.test(v))) return 'yesno';
  if (scalars.every((v) => /^-?\d+(\.\d+)?$/.test(v) && Number.isFinite(Number(v)))) return 'number';
  if (scalars.every((v) => /^\d{4}-\d{2}-\d{2}$/.test(v))) return 'date';
  return 'text';
}

function valueAs(type: FieldType, value: markdown.FrontMatterValue): StoredFieldValue | undefined {
  if (value === null) return undefined;
  if (typeof value !== 'string') {
    const joined = value.join(', ');
    return joined === '' ? undefined : joined.slice(0, MAX_FIELD_TEXT);
  }
  if (type === 'yesno') return /^true$/i.test(value);
  if (type === 'number') return Number(value);
  return value === '' ? undefined : value.slice(0, MAX_FIELD_TEXT);
}

const MAX_TITLE = 1024;

interface Bookmark {
  readonly type?: unknown;
  readonly path?: unknown;
  readonly title?: unknown;
  readonly items?: unknown;
}

export function readObsidian(
  read: Vault,
  idFor: ImportIdFor,
  nowMs: () => number = Date.now,
  sourceName: string = OBSIDIAN,
): ObsidianJournal {
  const { vault, prefix } = withoutRoot(read);
  const notes = vault.files.filter((f) => isNote(f.path));
  const pictures = vault.files.filter((f) => isPicture(f.path));
  const others = vault.files.filter(
    (f) => !isHidden(f.path) && !isNote(f.path) && !isPicture(f.path) && extensionOf(f.path) !== 'canvas' && f.path !== BOOKMARKS,
  );
  const fileIds = new Set<string>();
  const leftOut = { settings: 0, canvas: 0, other: 0, bookmarks: 0, embeds: 0 };
  for (const file of vault.files) {
    if (isNote(file.path) || isPicture(file.path) || file.path === BOOKMARKS) continue;
    if (file.path.startsWith('.obsidian/')) leftOut.settings += 1;
    else if (extensionOf(file.path) === 'canvas' && !isHidden(file.path)) leftOut.canvas += 1;
    else leftOut.other += 1;
  }

  const exported = new Map<string, WrenmiFrontMatter>();
  for (const note of notes) {
    const found = wrenmiFrontMatter(fromUtf8(note.bytes ?? new Uint8Array()));
    if (found !== null) exported.set(note.path, found);
  }
  const wholeExport = notes.length > 0 && exported.size === notes.length;
  const exportNotebookId = (parts: readonly string[]): string => hex(idFor(`wrenmi-markdown:notebook:${JSON.stringify(parts)}`));
  const exportNotebooks = new Map<string, ImportNotebook>();
  if (wholeExport) {
    for (const front of exported.values()) {
      const parts = front.notebook ?? [];
      for (let depth = 1; depth <= parts.length; depth++) {
        const id = exportNotebookId(parts.slice(0, depth));
        if (exportNotebooks.has(id)) continue;
        exportNotebooks.set(id, { id, title: parts[depth - 1]!, parentId: depth === 1 ? null : exportNotebookId(parts.slice(0, depth - 1)) });
      }
    }
  }

  const folders = new Set<string>();
  const addFolder = (path: string): void => {
    for (let at = path; at !== '' && !folders.has(at); at = folderOf(at)) folders.add(at);
  };
  if (!wholeExport) {
    for (const folder of vault.folders) if (!isHidden(folder) && folder !== '') addFolder(folder);
    for (const file of [...notes, ...pictures]) addFolder(folderOf(file.path));
  }
  const folderId = (path: string): string => hex(idFor(`obsidian:folder:${path}`));
  const notebooks: ImportNotebook[] = [
    ...[...folders]
      .sort((a, b) => a.localeCompare(b))
      .map((path) => ({ id: folderId(path), title: nameOf(path).slice(0, MAX_TITLE), parentId: folderOf(path) === '' ? null : folderId(folderOf(path)) })),
    ...exportNotebooks.values(),
  ];

  const noteId = (path: string): Uint8Array => idFor(`obsidian:note:${path}`);
  const byName = noteFinder(notes.map((n) => n.path));
  const byTitle = new Map([...exported].map(([path, front]) => [front.title.toLocaleLowerCase(), path]));
  const findNote = (target: string): string | null =>
    byName(target) ?? byTitle.get(withoutMd(target.trim()).toLocaleLowerCase()) ?? null;
  const findFile = fileFinder([...pictures, ...others].map((p) => p.path));
  const isOther = (path: string | null): boolean => path !== null && others.some((o) => o.path === path);
  const pictureId = (path: string): string => hex(idFor(`obsidian:file:${path}`));
  const attachments = new Map<string, ImportAttachment>();
  const picture = (path: string | null): string | null => {
    if (path === null) return null;
    const id = pictureId(path);
    const file = [...pictures, ...others].find((p) => p.path === path)!;
    const type = PICTURES[extensionOf(path)] ?? AUDIO[extensionOf(path)] ?? OTHER_TYPES[extensionOf(path)] ?? 'application/octet-stream';
    attachments.set(id, { id, mediaType: type, byteLength: file.size, path: prefix + path });
    if (isOther(path)) fileIds.add(id);
    return id;
  };

  const anyTime = vault.files.flatMap((f) => f.times).filter((t) => t > 0);
  const fallbackTime = anyTime.length > 0 ? Math.min(...anyTime) : nowMs();

  const fieldId = (key: string): string => hex(idFor(`obsidian:field:${key.toLocaleLowerCase()}`));
  const parsedNotes = notes.map((file) => {
    const text = fromUtf8(file.bytes ?? new Uint8Array()).replace(/^\uFEFF/, '');
    let embeds = 0;
    const from = folderOf(file.path);
    const translated = outsideCode(text, (part, line) =>
      part
        .replace(/!\[\[([^\]\n]+)\]\]/g, (whole, inner: string) => {
          const [name = '', size] = inner.split('|');
          const target = name.split('#')[0] as string;
          if (PICTURES[extensionOf(target)] !== undefined) {
            const id = picture(findFile(target, from));
            return id === null ? whole : `![${size === undefined ? '' : `|${size}`}](wrenmi:${id})`;
          }
          if (isAudio(target)) {
            const id = picture(findFile(target, from));
            return id === null ? whole : `![${escapeName(nameOf(target))}](wrenmi:audio/${id})`;
          }
          if (extensionOf(target) !== 'md' && isOther(findFile(target, from))) {
            const id = picture(findFile(target, from));
            return id === null ? whole : `![${escapeName(nameOf(target))}](wrenmi:file/${id})`;
          }
          const note = findNote(target);
          if (note === null) return whole;
          if (line && part.trim() === whole) return `!<wrenmi:entry/${hex(noteId(note))}>`;
          embeds += 1;
          return `[[${name}]]`;
        })
        .replace(/!\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^)\s]+))(\s+"[^"\n]*")?\)/g, (whole, alt: string, angled?: string, bare?: string, title?: string) => {
          const src = (angled ?? bare) as string;
          if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return whole;
          const found = findFile(src, from);
          const id = picture(found);
          if (id !== null && isAudio(src)) {
            return title === undefined ? `![${alt === '' ? escapeName(nameOf(src)) : alt}](wrenmi:audio/${id})` : whole;
          }
          if (id !== null && isOther(found)) {
            return title === undefined ? `![${alt === '' ? escapeName(nameOf(src)) : alt}](wrenmi:file/${id})` : whole;
          }
          const source = title !== undefined && markdown.isWebPictureSrc(title.trim().slice(1, -1)) ? title : '';
          return id === null ? whole : `![${alt}](wrenmi:${id}${source})`;
        })
        .replace(/(?<!!)\[\[([^\]\n|#]+)(?:\|([^\]\n]*))?\]\]/g, (whole, target: string, label?: string) => {
          if (extensionOf(target) === 'md' || extensionOf(target) === '') return whole;
          const found = findFile(target, from);
          if (!isOther(found)) return whole;
          const id = picture(found);
          return id === null ? whole : `![${escapeName(label ?? nameOf(target))}](wrenmi:file/${id})`;
        })
        .replace(/(?<!!)\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^)\s]+))\)/g, (whole, words: string, angled?: string, bare?: string) => {
          const src = (angled ?? bare) as string;
          if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('#') || extensionOf(src) === 'md') return whole;
          let decoded: string;
          try {
            decoded = decodeURIComponent(src);
          } catch {
            return whole;
          }
          const found = findFile(decoded, from);
          if (!isOther(found)) return whole;
          const id = picture(found);
          return id === null ? whole : `![${words === '' ? escapeName(nameOf(decoded)) : words}](wrenmi:file/${id})`;
        }),
    );
    const parsed = markdown.parseMarkdown(translated, { footnotes: true, noteId: newNoteMarkId });
    leftOut.embeds += embeds;
    return { file, text, parsed };
  });

  const propertyValues = new Map<string, { name: string; values: markdown.FrontMatterValue[] }>();
  for (const { parsed } of parsedNotes) {
    for (const [key, value] of parsed.frontMatter?.fields ?? []) {
      if (TAG_KEYS.has(key.toLocaleLowerCase())) continue;
      const folded = key.toLocaleLowerCase();
      const seen = propertyValues.get(folded) ?? { name: key, values: [] };
      seen.values.push(value);
      propertyValues.set(folded, seen);
    }
  }
  const types = new Map([...propertyValues].map(([key, { values }]) => [key, typeOf(values)]));
  const fieldsUsed = new Set<string>();
  const exportedValues = new Map<string, { name: string; values: StoredFieldValue[] }>();
  for (const front of exported.values()) {
    for (const [name, value] of front.fields) {
      const folded = name.toLocaleLowerCase();
      const seen = exportedValues.get(folded) ?? { name, values: [] };
      seen.values.push(value);
      exportedValues.set(folded, seen);
    }
  }
  for (const [key, { name, values }] of exportedValues) {
    if (!propertyValues.has(key)) {
      propertyValues.set(key, { name, values: [] });
      types.set(key, exportedTypeOf(values));
    }
  }

  const sectionAnchor = (path: string, index: number): string =>
    hex(idFor(`obsidian:section:${path}:${String(index)}`)).slice(0, 12);
  const sectionsByPath = new Map(
    parsedNotes.map(({ file, parsed }) => [file.path, headingWords(parsed.doc.content).map((w) => w.toLocaleLowerCase())]),
  );
  const sectionOf = (path: string, heading: string): string | null => {
    const wanted = (heading.split('#').pop() ?? '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
    const index = sectionsByPath.get(path)?.indexOf(wanted) ?? -1;
    return wanted === '' || index === -1 ? null : sectionAnchor(path, index);
  };

  const reports = new Map<string, DayOneEntryReport>();
  const entries = parsedNotes.map(({ file, text, parsed }): ImportEntry => {
    const docId = noteId(file.path);
    const ownExport = exported.get(file.path);
    const title = (ownExport?.title ?? withoutMd(nameOf(file.path))).slice(0, MAX_TITLE);
    const asWritten: string[] = [];
    const linked = withSectionAnchors(parsed.doc.content, (index) => sectionAnchor(file.path, index)).map((block) =>
      mapInline(block, (node) => {
        if (node.type !== 'wikiLink') return node;
        const target = node.attrs.target.trim() === '' && node.attrs.heading !== null ? file.path : findNote(node.attrs.target);
        if (target === null) return node;
        const anchor = node.attrs.heading === null ? null : sectionOf(target, node.attrs.heading);
        if (node.attrs.heading !== null && anchor === null) {
          const label = node.attrs.label === null ? '' : `|${node.attrs.label}`;
          asWritten.push(`[[${node.attrs.target}#${node.attrs.heading}${label}]]`);
        }
        const label = node.attrs.label?.trim() ?? '';
        return {
          type: 'wrenmiLink',
          attrs: {
            kind: 'entry',
            docId: hex(noteId(target)),
            ...(label === '' ? {} : { label }),
            ...(anchor === null ? {} : { anchor }),
          },
        };
      }),
    );
    const first = linked[0];
    const content =
      ownExport === undefined && first?.type === 'heading' && plainWords(first.content).toLocaleLowerCase() === title.toLocaleLowerCase()
        ? linked.slice(1)
        : linked;

    const front = parsed.frontMatter;
    const tags = uniqueTags([
      ...frontMatterTags(front?.fields.get('tags') ?? front?.fields.get('tag')),
      ...inlineTags(text.replace(/^---\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(\n|$)/, '')),
    ]);
    const doc = newDocument();
    doc.transact(() => {
      markdown.writeFragment(bodyFragment(doc), { type: 'doc', content });
      markdown.writeNotes(doc, parsed.notes, Date.now());
      const map = doc.getMap(FIELDS_MAP);
      for (const [key, raw] of front?.fields ?? []) {
        const folded = key.toLocaleLowerCase();
        if (TAG_KEYS.has(folded)) continue;
        if (ownExport !== undefined && EXPORT_KEYS.has(folded)) continue;
        const value = valueAs(types.get(folded) ?? 'text', raw);
        if (value === undefined) continue;
        map.set(fieldId(key), value);
        fieldsUsed.add(folded);
      }
      for (const [name, raw] of ownExport?.fields ?? []) {
        const folded = name.toLocaleLowerCase();
        const value = typeof raw === 'string' ? raw.slice(0, MAX_FIELD_TEXT) : raw;
        if (value === '') continue;
        map.set(fieldId(name), value);
        fieldsUsed.add(folded);
      }
      doc.getMap(ENTRY_META_FIELD).set(IMPORTED_KEY, {
        source: sourceName,
        id: file.path,
        fields: {
          ...(front !== null ? { 'front matter': front.raw } : {}),
          ...(asWritten.length > 0 ? { 'links as written': asWritten } : {}),
        },
      });
    });
    reports.set(hex(docId), { kept: parsed.report.kept, unsupported: { video: 0, audio: 0, pdf: 0 } });

    const times = file.times.filter((t) => t > 0);
    const at = times.length > 0 ? Math.min(...times) : fallbackTime;
    return {
      docId,
      title,
      bodyState: encodeState(doc),
      tags,
      createdAt: ownExport?.createdAt ?? at,
      updatedAt: ownExport?.updatedAt ?? at,
      deletedAt: ownExport?.trashedAt ?? null,
      attachments: [...new Set(collectPictures(content))],
      notebookId: wholeExport
        ? ownExport?.notebook === undefined
          ? null
          : exportNotebookId(ownExport.notebook)
        : folderOf(file.path) === ''
          ? null
          : folderId(folderOf(file.path)),
    };
  });

  const fields: ImportField[] = [...propertyValues]
    .filter(([key]) => fieldsUsed.has(key))
    .map(([key, { name }]) => ({ id: fieldId(key), name, type: types.get(key) ?? 'text', options: [], scope: { kind: 'all' } }));

  const bookmarks = vault.files.find((f) => f.path === BOOKMARKS);
  const { pins, unmatched } = bookmarksToPins(bookmarks?.bytes, notes.map((n) => n.path), [...folders], (path) =>
    hex(noteId(path)), folderId);
  leftOut.bookmarks = unmatched;
  leftOut.other = Math.max(0, leftOut.other - fileIds.size);

  return {
    exportedAt: null,
    notebooks,
    ...(fields.length > 0 ? { fields } : {}),
    ...(pins.length > 0 ? { pins } : {}),
    entries,
    attachments: [...attachments.values()],
    reports,
    leftOut,
  };
}

const escapeName = (name: string): string => name.replace(/([\\[\]|])/g, '\\$1');

export function collectPictures(blocks: readonly markdown.Block[]): string[] {
  const out: string[] = [];
  for (const block of blocks) {
    mapInline(block, (node) => {
      if (node.type === 'attachmentImage' || node.type === 'attachmentAudio' || node.type === 'attachmentFile') out.push(node.attrs.blobId);
      return node;
    });
  }
  return out;
}

export function bookmarksToPins(
  bytes: Uint8Array | undefined,
  notes: readonly string[],
  folders: readonly string[],
  noteId: (path: string) => string,
  folderId: (path: string) => string,
): { pins: ImportPinItem[]; unmatched: number } {
  if (bytes === undefined) return { pins: [], unmatched: 0 };
  let root: unknown;
  try {
    root = JSON.parse(fromUtf8(bytes));
  } catch {
    return { pins: [], unmatched: 0 };
  }
  const items = (root as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return { pins: [], unmatched: 0 };

  const byLength = (paths: readonly string[]) => [...paths].sort((a, b) => b.length - a.length);
  const notesLongest = byLength(notes);
  const foldersLongest = byLength(folders);
  const endsWith = (path: string, candidate: string): boolean => path === candidate || path.endsWith(`/${candidate}`);
  let unmatched = 0;
  const idOf = (bookmark: Bookmark): string | null => {
    const path = typeof bookmark.path === 'string' ? bookmark.path.replace(/^\/+|\/+$/g, '') : '';
    if (path === '') return null;
    if (bookmark.type === 'file') {
      const note = notesLongest.find((n) => endsWith(path, n));
      return note === undefined ? null : noteId(note);
    }
    if (bookmark.type === 'folder') {
      const folder = foldersLongest.find((f) => endsWith(path, f));
      return folder === undefined ? null : folderId(folder);
    }
    return null;
  };

  const pins: ImportPinItem[] = [];
  const walk = (list: readonly unknown[], group: string | null): string[] => {
    const ids: string[] = [];
    for (const raw of list) {
      if (typeof raw !== 'object' || raw === null) continue;
      const bookmark = raw as Bookmark;
      if (bookmark.type === 'group') {
        const name = typeof bookmark.title === 'string' && bookmark.title.trim() !== '' ? bookmark.title.trim() : 'Bookmarks';
        const full = group === null ? name : `${group} / ${name}`;
        const at = pins.length;
        const inside = walk(Array.isArray(bookmark.items) ? bookmark.items : [], full);
        pins.splice(at, 0, { kind: 'group', name: full, ids: inside });
        continue;
      }
      const id = idOf(bookmark);
      if (id === null) {
        unmatched += 1;
        continue;
      }
      if (group === null) pins.push({ kind: 'pin', id });
      else ids.push(id);
    }
    return ids;
  };
  walk(items, null);
  return { pins, unmatched };
}
