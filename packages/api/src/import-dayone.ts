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

import type { ImportAttachment, ImportEntry, ImportField, ImportJournal, ImportNotebook } from './import-model.js';

export const DAY_ONE = 'Day One';

export class NotADayOneExportError extends Error {}

export type ImportIdFor = (source: string) => Uint8Array;

interface DayOneMedia {
  readonly identifier?: unknown;
  readonly md5?: unknown;
  readonly type?: unknown;
  readonly format?: unknown;
  readonly fileSize?: unknown;
  readonly title?: unknown;
  readonly pdfName?: unknown;
}

const MEDIA = [
  { key: 'photos', folder: 'photos', kind: 'picture' },
  { key: 'videos', folder: 'videos', kind: 'file' },
  { key: 'audios', folder: 'audios', kind: 'audio' },
  { key: 'pdfAttachments', folder: 'pdfs', kind: 'file' },
] as const;

const FILE_TYPES: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
};

const AUDIO_TYPES: Readonly<Record<string, string>> = {
  m4a: 'audio/mp4',
  aac: 'audio/mp4',
  mp4: 'audio/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
};

export const DAY_ONE_FIELDS = [
  { key: 'location', name: 'Place', type: 'place' },
  { key: 'weather', name: 'Weather', type: 'weather' },
  { key: 'starred', name: 'Starred', type: 'yesno' },
  { key: 'isPinned', name: 'Pinned', type: 'yesno', pins: true },
  { key: 'isAllDay', name: 'All day', type: 'yesno' },
  { key: 'timeZone', name: 'Time zone', type: 'text' },
  { key: 'device', name: 'Device', type: 'text' },
] as const;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);
const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const record = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const parts = <T extends Record<string, unknown>>(value: T): T | undefined => {
  const kept = Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
  return Object.keys(kept).length === 0 ? undefined : kept;
};

export function dayOneFieldValues(entry: Readonly<Record<string, unknown>>): Partial<Record<string, StoredFieldValue>> {
  const out: Record<string, StoredFieldValue> = {};
  const location = record(entry['location']);
  if (location !== null) {
    const latitude = finite(location['latitude']);
    const longitude = finite(location['longitude']);
    const place = parts({
      name: str(location['placeName']),
      locality: str(location['localityName']),
      region: str(location['administrativeArea']),
      country: str(location['country']),
      latitude: latitude !== undefined && Math.abs(latitude) <= 90 ? latitude : undefined,
      longitude: longitude !== undefined && Math.abs(longitude) <= 180 ? longitude : undefined,
    });
    if (place !== undefined) out['location'] = place;
  }
  const weather = record(entry['weather']);
  if (weather !== null) {
    const humidity = finite(weather['relativeHumidity']);
    const wind = finite(weather['windSpeedKPH']);
    const pressure = finite(weather['pressureMB']);
    const value = parts({
      conditions: str(weather['conditionsDescription']),
      temperatureC: finite(weather['temperatureCelsius']),
      humidity: humidity !== undefined && humidity >= 0 && humidity <= 100 ? humidity : undefined,
      windKph: wind !== undefined && wind >= 0 ? wind : undefined,
      pressureHpa: pressure !== undefined && pressure >= 0 ? pressure : undefined,
      moon: str(weather['moonPhaseCode'])?.replace(/-/g, ' '),
    });
    if (value !== undefined) out['weather'] = value;
  }
  if (entry['starred'] === true) out['starred'] = true;
  if (entry['isPinned'] === true) out['isPinned'] = true;
  if (entry['isAllDay'] === true) out['isAllDay'] = true;
  const zone = str(entry['timeZone']);
  if (zone !== undefined) out['timeZone'] = zone;
  const device = [entry['creationDevice'], entry['creationDeviceModel'], entry['creationOSName'], entry['creationOSVersion']]
    .map(str)
    .filter((p): p is string => p !== undefined);
  if (device.length > 0) out['device'] = device.join(' · ');
  return out;
}

const MAPPED = new Set(['text', 'richText', 'tags', 'creationDate', 'modifiedDate']);

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  heic: 'image/heic',
  webp: 'image/webp',
  tiff: 'image/tiff',
};

const ENTRY_ID = /^[0-9A-Fa-f]{32}$/;

function journalFiles(members: readonly ExportFile[]): ExportFile[] {
  return members.filter((m) => m.path.endsWith('.json') && !m.path.includes('/'));
}

function parse(file: ExportFile): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(fromUtf8(file.bytes));
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function isDayOneExport(members: readonly ExportFile[]): boolean {
  const journals = journalFiles(members);
  if (journals.length === 0) return false;
  return journals.every((file) => {
    const root = parse(file);
    const metadata = root?.['metadata'] as Record<string, unknown> | undefined;
    const entries = root?.['entries'];
    return (
      typeof metadata?.['version'] === 'string' &&
      Array.isArray(entries) &&
      entries.every((e) => typeof (e as Record<string, unknown> | null)?.['uuid'] === 'string')
    );
  });
}

export function dayOneVersions(members: readonly ExportFile[]): string[] {
  const found = journalFiles(members).map((file) => (parse(file)?.['metadata'] as Record<string, unknown> | undefined)?.['version']);
  return [...new Set(found.filter((v): v is string => typeof v === 'string'))];
}

function fail(what: string): never {
  throw new NotADayOneExportError(what);
}

function timeOf(value: unknown, fallback: number | null, what: string): number {
  if (value === undefined || value === null) {
    if (fallback === null) fail(`${what} is missing`);
    return fallback;
  }
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(ms)) fail(`${what} is not a date`);
  return ms;
}

export const DAYONE_ENTRY = /https:\/\/dayone\.me\/journals\/(\d+)\/([0-9A-Fa-f]{32})|dayone2:\/\/view\?entryId=([0-9A-Fa-f]{32})/;

export const DAYONE_JOURNAL = /^https:\/\/dayone\.me\/journals\/(\d+)\/?$/;

export const journalPlaceholder = (idFor: ImportIdFor, journal: string): Uint8Array => idFor(`dayone:journal-id:${journal}`);

export interface Translation {
  readonly pictures: ReadonlySet<string>;
  readonly audio?: ReadonlyMap<string, string | null>;
  readonly files?: ReadonlyMap<string, string | null>;
  readonly entryId: (uuid: string) => Uint8Array;
  readonly journals?: ReadonlyMap<string, string>;
  readonly journalId?: (journal: string) => Uint8Array;
  readonly links?: Map<string, string>;
}

export function translateText(text: string, translation: Translation): string {
  const { pictures } = translation;
  const entryLink = (uuid: string, address: string): string => {
    const docId = hex(translation.entryId(uuid.toUpperCase()));
    translation.links?.set(docId, address);
    return `<wrenmi:entry/${docId}>`;
  };
  const journalLink = (journal: string, whole: string, address: string): string => {
    const notebook = translation.journals?.get(journal);
    if (notebook !== undefined) return `<wrenmi:notebook/${notebook}>`;
    if (translation.journalId === undefined) return whole;
    const docId = hex(translation.journalId(journal));
    translation.links?.set(docId, address);
    return `<wrenmi:notebook/${docId}>`;
  };
  return (
    text
      .replace(/\r\n?/g, '\n')
      .replace(/<br\s*\/?>[ \t]*$/gim, '')
      .replace(/!\[([^\]\n]*)\]\(dayone-moment:\/\/([0-9A-Fa-f]{32})\)/g, (whole, alt: string, id: string) =>
        pictures.has(id.toLowerCase()) ? `![${alt}](wrenmi:${id.toLowerCase()})` : whole,
      )
      .replace(/!\[([^\]\n]*)\]\(dayone-moment:\/audio\/([0-9A-Fa-f]{32})\)/g, (whole, alt: string, id: string) => {
        const key = id.toLowerCase();
        if (translation.audio?.has(key) !== true) return whole;
        const name = alt !== '' ? alt : (translation.audio.get(key) ?? '');
        return `![${name.replace(/([\\[\]|])/g, '\\$1')}](wrenmi:audio/${key})`;
      })
      .replace(/!\[([^\]\n]*)\]\(dayone-moment:\/(?:pdfAttachment|video)\/([0-9A-Fa-f]{32})\)/g, (whole, alt: string, id: string) => {
        const key = id.toLowerCase();
        if (translation.files?.has(key) !== true) return whole;
        const name = alt !== '' ? alt : (translation.files.get(key) ?? '');
        return `![${name.replace(/([\\[\]|])/g, '\\$1')}](wrenmi:file/${key})`;
      })
      .replace(
        /\[(https:\/\/dayone\.me\/journals\/\d+\/([0-9A-Fa-f]{32}))\]\(<?\1>?\)/g,
        (_whole, url: string, id: string) => entryLink(id, url),
      )
      .replace(/<(https:\/\/dayone\.me\/journals\/\d+\/([0-9A-Fa-f]{32}))>/g, (_whole, url: string, id: string) =>
        entryLink(id, url),
      )
      .replace(/<?(dayone2:\/\/view\?entryId=([0-9A-Fa-f]{32}))>?/g, (_whole, url: string, id: string) =>
        entryLink(id, url),
      )
      .replace(
        /\[(https:\/\/dayone\.me\/journals\/(\d+))\]\(<?\1>?\)|<(https:\/\/dayone\.me\/journals\/(\d+))>/g,
        (whole, ua: string | undefined, a: string | undefined, ub: string | undefined, b: string | undefined) =>
          journalLink((a ?? b) as string, whole, (ua ?? ub) as string),
      )
  );
}

function plainWords(content: readonly markdown.InlineNode[]): string {
  return content
    .map((node) => (node.type === 'text' ? node.text : node.type === 'hardBreak' ? ' ' : ''))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

const MAX_TITLE = 1024;

export function titleAndBody(doc: markdown.Doc): { title: string; content: readonly markdown.Block[] } {
  const first = doc.content[0];
  if (first?.type === 'heading') {
    const title = plainWords(first.content);
    if (title !== '') return { title: title.slice(0, MAX_TITLE), content: doc.content.slice(1) };
  }
  for (const block of doc.content) {
    if (block.type !== 'paragraph' && block.type !== 'heading') continue;
    const line: markdown.InlineNode[] = [];
    for (const node of block.content) {
      if (node.type === 'hardBreak') break;
      line.push(node);
    }
    const title = plainWords(line);
    if (title !== '') return { title: title.slice(0, MAX_TITLE), content: doc.content };
  }
  return { title: '', content: doc.content };
}

export interface DayOneEntryReport {
  readonly kept: Readonly<Partial<Record<markdown.KeptReason, number>>>;
  readonly unsupported: Readonly<Record<'video' | 'audio' | 'pdf', number>>;
}

export interface DayOneJournal extends ImportJournal {
  readonly reports: ReadonlyMap<string, DayOneEntryReport>;
}

export function readDayOne(members: readonly ExportFile[], idFor: ImportIdFor): DayOneJournal {
  const journals = journalFiles(members)
    .map((file) => ({ name: file.path.replace(/\.json$/, ''), root: parse(file) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (journals.length === 0) fail('there is no journal in this Day One export');

  const entryIds = new Map<string, Uint8Array>();
  const journalIds = new Map<string, string>();
  const notebookOfEntry = new Map<string, string>();
  const raws: { journal: string; notebookId: string; entry: Record<string, unknown> }[] = [];
  const notebooks: ImportNotebook[] = [];
  for (const { name, root } of journals) {
    const entries = root?.['entries'];
    if (!Array.isArray(entries)) fail(`${name}.json is not a Day One journal`);
    const notebookId = hex(idFor(`dayone:journal:${name}`));
    notebooks.push({ id: notebookId, title: name.slice(0, MAX_TITLE) || DAY_ONE, parentId: null });
    for (const raw of entries) {
      const entry = raw as Record<string, unknown>;
      const uuid = entry['uuid'];
      if (typeof uuid !== 'string' || !ENTRY_ID.test(uuid)) fail(`an entry in ${name}.json has no Day One id`);
      if (entryIds.has(uuid.toUpperCase())) fail(`two entries share the Day One id ${uuid}`);
      entryIds.set(uuid.toUpperCase(), idFor(`dayone:entry:${uuid.toUpperCase()}`));
      notebookOfEntry.set(uuid.toUpperCase(), notebookId);
      raws.push({ journal: name, notebookId, entry });
    }
  }
  for (const { entry } of raws) {
    const text = typeof entry['text'] === 'string' ? entry['text'] : '';
    for (const match of text.matchAll(new RegExp(DAYONE_ENTRY.source, 'g'))) {
      const [, journal, uuid] = match;
      if (journal === undefined || uuid === undefined) continue;
      const notebook = notebookOfEntry.get(uuid.toUpperCase());
      if (notebook !== undefined) journalIds.set(journal, notebook);
    }
  }
  const entryId = (uuid: string): Uint8Array => entryIds.get(uuid) ?? idFor(`dayone:entry:${uuid}`);

  const paths = new Set(members.map((m) => m.path));
  const attachments = new Map<string, ImportAttachment>();
  const reports = new Map<string, DayOneEntryReport>();
  const fieldIdFor = (key: string): string => hex(idFor(`dayone:field:${key}`));
  const fieldsUsed = new Set<string>();

  const entries = raws.map(({ journal, notebookId, entry }): ImportEntry => {
    const uuid = (entry['uuid'] as string).toUpperCase();
    const docId = entryIds.get(uuid)!;
    const where = `${journal}.json, entry ${uuid}`;

    const unsupported = { video: 0, audio: 0, pdf: 0 };
    const pictures = new Set<string>();
    const audio = new Map<string, string | null>();
    const files = new Map<string, string | null>();
    for (const media of MEDIA) {
      const list = entry[media.key];
      if (!Array.isArray(list)) continue;
      for (const item of list as DayOneMedia[]) {
        const id = typeof item.identifier === 'string' ? item.identifier.toLowerCase() : '';
        const extension = media.kind === 'audio' ? (item.format ?? item.type) : (item.type ?? (media.key === 'pdfAttachments' ? 'pdf' : undefined));
        const type = typeof extension === 'string' ? extension.toLowerCase() : '';
        if (!/^[0-9a-f]{32}$/.test(id) || typeof item.md5 !== 'string' || !/^[0-9a-f]{32}$/i.test(item.md5)) continue;
        if (!/^[a-z0-9]{1,8}$/.test(type)) continue;
        const named = [item.title, item.pdfName].find((v): v is string => typeof v === 'string' && v.trim() !== '');
        if (media.kind === 'audio') audio.set(id, named?.trim() ?? null);
        else if (media.kind === 'file') files.set(id, named?.trim() ?? null);
        else pictures.add(id);
        const path = `${media.folder}/${item.md5}.${type}`;
        attachments.set(id, {
          id,
          mediaType:
            media.kind === 'audio'
              ? (AUDIO_TYPES[type] ?? `audio/${type}`)
              : media.kind === 'file'
                ? (FILE_TYPES[type] ?? 'application/octet-stream')
                : (IMAGE_TYPES[type] ?? `image/${type}`),
          byteLength: typeof item.fileSize === 'number' && paths.has(path) ? item.fileSize : 0,
          path,
        });
      }
    }

    const text = typeof entry['text'] === 'string' ? entry['text'] : '';
    const links = new Map<string, string>();
    let translated = translateText(text, {
      pictures,
      audio,
      files,
      entryId,
      journals: journalIds,
      journalId: (journal) => journalPlaceholder(idFor, journal),
      links,
    });
    for (const [kind, held] of [['audio', audio], ['file', files]] as const) {
      for (const [id, name] of held) {
        if (translated.includes(`wrenmi:${kind}/${id}`)) continue;
        translated += `\n\n![${(name ?? '').replace(/([\\[\]|])/g, '\\$1')}](wrenmi:${kind}/${id})`;
      }
    }
    const parsed = markdown.parseBody(translated);
    const { title, content } = titleAndBody(parsed.doc);

    const doc = newDocument();
    const fields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(entry)) if (!MAPPED.has(key)) fields[key] = value;
    const values = dayOneFieldValues(entry);
    doc.transact(() => {
      markdown.writeFragment(bodyFragment(doc), { type: 'doc', content });
      const map = doc.getMap(FIELDS_MAP);
      for (const [key, value] of Object.entries(values)) {
        if (value === undefined) continue;
        map.set(fieldIdFor(key), value);
        fieldsUsed.add(key);
      }
      doc.getMap(ENTRY_META_FIELD).set(IMPORTED_KEY, {
        source: DAY_ONE,
        id: uuid,
        fields,
        ...(links.size > 0 ? { links: Object.fromEntries(links) } : {}),
      });
    });
    reports.set(hex(docId), { kept: parsed.report.kept, unsupported });

    const createdAt = timeOf(entry['creationDate'], null, `${where}: creationDate`);
    const tags = Array.isArray(entry['tags']) ? entry['tags'].filter((t): t is string => typeof t === 'string') : [];
    return {
      docId,
      title,
      bodyState: encodeState(doc),
      tags,
      createdAt,
      updatedAt: timeOf(entry['modifiedDate'], createdAt, `${where}: modifiedDate`),
      deletedAt: null,
      attachments: [...pictures, ...audio.keys(), ...files.keys()],
      notebookId,
    };
  });

  const fields: ImportField[] = DAY_ONE_FIELDS.filter((f) => fieldsUsed.has(f.key)).map((f) => ({
    id: fieldIdFor(f.key),
    name: f.name,
    type: f.type,
    options: [],
    scope: { kind: 'all' },
    ...('pins' in f ? { pins: true as const } : {}),
  }));
  return {
    exportedAt: null,
    notebooks,
    ...(fields.length > 0 ? { fields } : {}),
    entries,
    attachments: [...attachments.values()],
    reports,
  };
}
