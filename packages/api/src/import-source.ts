import { lstat, open, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';

import { AN_APP_NAME, CreateFieldRequest, FieldRole, ICON, IMPORT_SOURCES, TagColour, type ImportSourceApp, type ImportSourceRules } from '@wrenmi/api-contract';
import {
  ARCHIVE_MAGIC,
  ID_BYTES,
  fromBase64,
  fromUtf8,
  type Argon2idFn,
  type ExportFile,
} from '@wrenmi/core';

import { decryptArchive } from './archive-decrypt.js';
import { IMPORT_FORMATS, isKnownVersion, knownVersions } from './import-formats.js';
import type { ImportAttachment, ImportEntry, ImportField, ImportJournal, ImportNotebook, ImportPinItem } from './import-model.js';
import { NotADayOneExportError, dayOneVersions, isDayOneExport, readDayOne, type DayOneEntryReport, type ImportIdFor } from './import-dayone.js';
import {
  JOPLIN_DATABASE,
  NotAJoplinExportError,
  isJoplinExport,
  isJoplinProfile,
  itemsFromDatabase,
  itemsFromExport,
  itemsFromSync,
  readJoplin,
  readSyncInfo,
  syncNeedsPassword,
  syncResourcePath,
  type JoplinData,
  type JoplinLeftOut,
  type JoplinSyncInfo,
} from './import-joplin.js';
import { DamagedJoplinDataError, WrongJoplinPasswordError, isJed, openJed, unlockMasterKeys } from './import-joplin-crypto.js';
import { MARKDOWN, OBSIDIAN, isObsidianVault, readObsidian, type Vault, type VaultFile, type VaultLeftOut } from './import-obsidian.js';
import { ImportOutOfBoundsError, WrongImportSourceError, checkJournal, sizeOf } from './import-rules.js';
import { NotASqliteError, readSqlite } from './sqlite-read.js';
import { NotATarError, looksLikeTar, readTarTree } from './tar-read.js';
import { LockedZipError, readZipTree, type ZipTree } from './zip-read.js';

export type { ImportAttachment, ImportEntry, ImportField, ImportJournal, ImportNotebook } from './import-model.js';

export type { ImportSourceApp } from '@wrenmi/api-contract';

export interface ImportSource {
  readonly app?: 'wrenmi' | 'dayone' | 'obsidian' | 'joplin' | 'markdown';
  readonly journal: ImportJournal;
  readonly reports?: ReadonlyMap<string, DayOneEntryReport>;
  readonly leftOut?: VaultLeftOut;
  readonly joplinLeftOut?: JoplinLeftOut;
  readonly unchecked?: { readonly format: string; readonly version: string };
  readonly read: (path: string) => Promise<Uint8Array | undefined>;
  readonly has: (path: string) => Promise<boolean>;
}

export class NotAnExportError extends Error {}

const JOURNAL_MEMBER = 'journal.json';

function fail(what: string): never {
  throw new NotAnExportError(what);
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(what);
  return value as Record<string, unknown>;
}

function asString(value: unknown, what: string): string {
  if (typeof value !== 'string') fail(what);
  return value;
}

function asTime(value: unknown, what: string): number {
  const ms = Date.parse(asString(value, what));
  if (Number.isNaN(ms)) fail(`${what}: not a date`);
  return ms;
}

const RECORD_ID = new RegExp(`^[0-9a-f]{${String(ID_BYTES * 2)}}$`, 'u');

function asRecordId(value: unknown, what: string): string {
  const text = asString(value, what);
  if (!RECORD_ID.test(text)) fail(`${what}: not an id this application would have written`);
  return text;
}

function asRecordIdOrNull(value: unknown, what: string): string | null {
  if (value === null || value === undefined) return null;
  return asRecordId(value, what);
}

function refuseRepeats(ids: readonly string[], what: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) fail(`two ${what} share the id ${id}`);
    seen.add(id);
  }
}

const MAX_NOTEBOOK_TITLE = 1024;

function asIdBytes(value: unknown, what: string): Uint8Array {
  const text = asRecordId(value, what);
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function parseJournal(bytes: Uint8Array): ImportJournal {
  let value: unknown;
  try {
    value = JSON.parse(fromUtf8(bytes));
  } catch {
    fail('that file is not readable as JSON');
  }
  const root = asRecord(value, 'the export is not a JSON object');

  if (root.format !== 'wrenmi-export') fail(`that file is not ${AN_APP_NAME} export`);
  if (root.version !== 1) fail(`this export is version ${String(root.version)}, which this build cannot read`);

  const rawEntries = root.entries;
  if (!Array.isArray(rawEntries)) fail('the export lists no entries');
  const rawAttachments = Array.isArray(root.attachments) ? root.attachments : [];

  const entries = rawEntries.map((raw, i): ImportEntry => {
    const e = asRecord(raw, `entry ${String(i)} is not an object`);
    const trashed = e.trashedAt;
    const tags = Array.isArray(e.tags) ? e.tags.map((t) => asString(t, `entry ${String(i)}: tag`)) : [];
    if (typeof e.bodyState !== 'string') {
      fail('this export was written before bodyState existed and cannot be imported faithfully');
    }
    let bodyState: Uint8Array;
    try {
      bodyState = fromBase64(e.bodyState);
    } catch {
      fail(`entry ${String(i)}: the body is damaged`);
    }
    return {
      docId: asIdBytes(e.docId, `entry ${String(i)}: docId`),
      title: asString(e.title, `entry ${String(i)}: title`),
      bodyState,
      tags,
      createdAt: asTime(e.createdAt, `entry ${String(i)}: createdAt`),
      updatedAt: asTime(e.updatedAt, `entry ${String(i)}: updatedAt`),
      deletedAt: trashed === null || trashed === undefined ? null : asTime(trashed, `entry ${String(i)}: trashedAt`),
      attachments: Array.isArray(e.attachments)
        ? e.attachments.map((a) => asString(a, `entry ${String(i)}: attachment`))
        : [],
      notebookId: asRecordIdOrNull(e.notebookId, `entry ${String(i)}: notebookId`),
    };
  });

  const rawNotebooks = root.notebooks === undefined ? [] : root.notebooks;
  if (!Array.isArray(rawNotebooks)) fail('the notebooks are not a list');
  const notebooks = rawNotebooks.map((raw, i): ImportNotebook => {
    const n = asRecord(raw, `notebook ${String(i)} is not an object`);
    const title = asString(n.title, `notebook ${String(i)}: title`);
    if (title.length === 0 || title.length > MAX_NOTEBOOK_TITLE) {
      fail(`notebook ${String(i)}: the name is empty or too long`);
    }
    if (n.id === null || n.id === undefined) fail(`notebook ${String(i)}: no id`);
    const id = asRecordId(n.id, `notebook ${String(i)}: id`);
    const icon = typeof n.icon === 'string' && ICON.test(n.icon) ? { icon: n.icon } : {};
    return { id, title, parentId: asRecordIdOrNull(n.parentId, `notebook ${String(i)}: parentId`), ...icon };
  });
  refuseRepeats(
    entries.map((e) => Array.from(e.docId, (b) => b.toString(16).padStart(2, '0')).join('')),
    'entries',
  );
  refuseRepeats(
    notebooks.map((n) => n.id),
    'notebooks',
  );

  const attachments = rawAttachments.map((raw, i): ImportAttachment => {
    const a = asRecord(raw, `attachment ${String(i)} is not an object`);
    return {
      id: asString(a.id, `attachment ${String(i)}: id`),
      mediaType: asString(a.mediaType, `attachment ${String(i)}: mediaType`),
      byteLength: typeof a.byteLength === 'number' ? a.byteLength : 0,
      path: asString(a.path, `attachment ${String(i)}: path`),
      ...(typeof a.name === 'string' && a.name.trim() !== '' ? { name: a.name } : {}),
      ...(a.description !== undefined || a.tags !== undefined || a.source !== undefined
        ? { details: { description: a.description, tags: a.tags, source: a.source } }
        : {}),
    };
  });

  const rawFields = root.fields === undefined ? [] : root.fields;
  if (!Array.isArray(rawFields)) fail('the fields are not a list');
  const fields = rawFields.map((raw, i): ImportField => {
    const f = asRecord(raw, `field ${String(i)} is not an object`);
    const parsed = CreateFieldRequest.safeParse({ name: f.name, type: f.type, options: f.options, scope: f.scope });
    const shownAs = {
      ...(f.showName === true ? { showName: true as const } : {}),
      ...(typeof f.icon === 'string' && ICON.test(f.icon) ? { icon: f.icon } : {}),
    };
    if (!parsed.success) fail(`field ${String(i)}: not a field this build can make`);
    const role = FieldRole.safeParse(f.role);
    return {
      id: asRecordId(f.id, `field ${String(i)}: id`),
      name: parsed.data.name,
      type: parsed.data.type,
      options: parsed.data.options,
      scope: parsed.data.scope,
      ...(role.success ? { role: role.data } : {}),
      ...shownAs,
    };
  });
  refuseRepeats(
    fields.map((f) => f.id),
    'fields',
  );

  const rawPins = root.pins === undefined ? [] : root.pins;
  if (!Array.isArray(rawPins)) fail('the pins are not a list');
  const pins = rawPins.map((raw, i): ImportPinItem => {
    if (typeof raw === 'string') return { kind: 'pin', id: asRecordId(raw, `pin ${String(i)}`) };
    const p = asRecord(raw, `pin ${String(i)} is not an object`);
    const known = TagColour.safeParse(p.colour);
    const colour = known.success ? { colour: known.data } : {};
    if (p.kind === 'group') {
      if (typeof p.name !== 'string' || p.name.trim() === '') fail(`pin group ${String(i)}: no name`);
      if (!Array.isArray(p.ids)) fail(`pin group ${String(i)}: the ids are not a list`);
      return {
        kind: 'group',
        name: p.name,
        ...colour,
        ...(typeof p.icon === 'string' && ICON.test(p.icon) ? { icon: p.icon } : {}),
        ids: p.ids.map((id, j) => asRecordId(id, `pin group ${String(i)}: id ${String(j)}`)),
      };
    }
    return { kind: 'pin', id: asRecordId(p.id, `pin ${String(i)}: id`), ...colour };
  });

  return {
    exportedAt: root.exportedAt === undefined ? null : asTime(root.exportedAt, 'exportedAt'),
    notebooks,
    ...(fields.length > 0 ? { fields } : {}),
    ...(pins.length > 0 ? { pins } : {}),
    entries,
    attachments,
  };
}

export async function folderSource(
  root: string,
  idFor?: ImportIdFor,
  rules: ImportSourceRules = IMPORT_SOURCES.wrenmi,
  app: ImportSourceApp = 'wrenmi',
  password = '',
): Promise<ImportSource> {
  const inside = await realpath(root);
  const reader = {
    read: async (path: string): Promise<Uint8Array | undefined> => {
      if (!isContained(path) || !(await isPlainFile(join(root, path), rules, inside))) return undefined;
      const bytes = await readFile(join(root, path)).catch(() => undefined);
      return bytes === undefined ? undefined : new Uint8Array(bytes);
    },
    has: async (path: string): Promise<boolean> =>
      isContained(path) && (await isPlainFile(join(root, path), rules, inside)),
  };
  const top = await topLevelJson(root, rules);
  if (idFor !== undefined && top.length > 0 && isDayOneExport(top)) return dayOneSource(top, idFor, reader);

  if (idFor !== undefined && app === 'joplin') {
    const names = await readdir(root).catch(() => [] as string[]);
    if (isJoplinProfile(names)) return await joplinProfileSource(root, names, idFor, reader);
    const items = await topLevelItems(root, rules);
    const sync = items.length > 0 ? readSyncInfo(await reader.read(SYNC_INFO)) : null;
    if (sync !== null) return await joplinSyncSource(items, sync, password, idFor, reader);
    if (isJoplinExport(items)) return joplinSource(itemsFromExport(items), idFor, reader);
    const inner = await soleFolder(root, names);
    if (inner !== null) return await folderSource(join(root, inner), idFor, rules, app, password);
    if (!(await reader.has(JOURNAL_MEMBER)) && !isDayOneExport(top)) {
      fail('that folder is neither Joplin’s profile folder, its sync folder nor its RAW export. Joplin’s Markdown export comes in as Markdown');
    }
  }

  const journalBytes = await reader.read(JOURNAL_MEMBER);
  if (journalBytes === undefined && idFor !== undefined && readsMarkdown(app)) {
    const vault = await walkVault(root, rules, true);
    if (isObsidianVault(vault)) return obsidianSource(vault, idFor, reader, app);
    fail('there is no note in that folder');
  }
  if (journalBytes === undefined) {
    fail(`no ${JOURNAL_MEMBER} in that folder — is it a Markdown export rather than a JSON one?`);
  }
  return { journal: parseJournal(journalBytes), ...reader };
}

const SYNC_INFO = 'info.json';

async function soleFolder(root: string, names: readonly string[]): Promise<string | null> {
  const counted = names.filter((n) => n !== '__MACOSX' && n !== '.DS_Store');
  if (counted.length !== 1) return null;
  const info = await lstat(join(root, counted[0]!)).catch(() => undefined);
  return info?.isDirectory() === true ? counted[0]! : null;
}

async function joplinSyncSource(
  items: readonly ExportFile[],
  sync: JoplinSyncInfo,
  password: string,
  idFor: ImportIdFor,
  reader: Pick<ImportSource, 'read' | 'has'>,
): Promise<ImportSource> {
  if (!isKnownVersion('joplin-sync', sync.version)) {
    fail(
      `Joplin’s sync folder is format ${String(sync.version)}, and this build reads format ${knownVersions('joplin-sync')}. ` +
        'Choose Joplin’s own folder, or export a JEX file from Joplin: File › Export all › JEX',
    );
  }
  const keys = syncNeedsPassword(items)
    ? password === ''
      ? (() => {
          throw new WrongJoplinPasswordError('this Joplin data is encrypted: it opens with the password chosen in Joplin');
        })()
      : await unlockMasterKeys(sync.keys, password)
    : new Map<string, string>();
  const { reports, leftOut, ...journal } = readJoplin(await itemsFromSync(items, keys), idFor, Date.now, syncResourcePath);
  return {
    app: 'joplin',
    journal,
    reports,
    joplinLeftOut: leftOut,
    read: async (path) => {
      const bytes = await reader.read(path);
      if (bytes === undefined || !isJed(bytes)) return bytes;
      try {
        const opened = await openJed(fromUtf8(bytes), keys, 'file');
        return opened === null ? undefined : (opened as Uint8Array);
      } catch (error) {
        if (error instanceof DamagedJoplinDataError) return undefined;
        throw error;
      }
    },
    has: reader.has,
  };
}

export async function joplinZipSource(
  bytes: Uint8Array,
  password: string,
  idFor: ImportIdFor,
  rules: ImportSourceRules = IMPORT_SOURCES.joplin,
): Promise<ImportSource> {
  const files = joplinZipFiles(readZipTree(bytes, password === '' ? undefined : password, rules).files);
  const byPath = new Map(files.map((file) => [file.path, file.bytes]));
  const reader = {
    read: (path: string) => Promise.resolve(byPath.get(path)),
    has: (path: string) => Promise.resolve(byPath.has(path)),
  };
  const items = files.filter((f) => /^[0-9a-f]{32}\.md$/.test(f.path));
  const sync = items.length > 0 ? readSyncInfo(byPath.get(SYNC_INFO)) : null;
  if (sync !== null) return await joplinSyncSource(items, sync, password, idFor, reader);
  if (isJoplinExport(items)) return joplinSource(itemsFromExport(items), idFor, reader);
  fail('that zip holds neither Joplin’s sync folder nor its RAW export');
}

function joplinZipFiles(members: readonly ExportFile[]): ExportFile[] {
  const own = members.filter((m) => !m.path.startsWith('__MACOSX/'));
  const tops = new Set(own.map((m) => m.path.split('/')[0]));
  const [only] = tops;
  if (tops.size !== 1 || only === undefined || own.some((m) => !m.path.includes('/'))) return [...own];
  return own.map((m) => ({ ...m, path: m.path.slice(only.length + 1) }));
}

function joplinSource(data: JoplinData, idFor: ImportIdFor, reader: Pick<ImportSource, 'read' | 'has'>): ImportSource {
  const { reports, leftOut, ...journal } = readJoplin(data, idFor);
  return { app: 'joplin', journal, reports, joplinLeftOut: leftOut, ...reader };
}

async function joplinProfileSource(
  root: string,
  names: readonly string[],
  idFor: ImportIdFor,
  reader: Pick<ImportSource, 'read' | 'has'>,
): Promise<ImportSource> {
  const pending = async (name: string): Promise<boolean> =>
    names.includes(name) && ((await stat(join(root, name)).catch(() => undefined))?.size ?? 0) > 0;
  if ((await pending(`${JOPLIN_DATABASE}-journal`)) || (await pending(`${JOPLIN_DATABASE}-wal`))) {
    fail('Joplin seems to be open, or was not closed properly. Quit Joplin, then choose its folder again');
  }
  const bytes = await reader.read(JOPLIN_DATABASE);
  if (bytes === undefined) fail('Joplin’s database could not be read');
  try {
    return joplinSource(itemsFromDatabase(readSqlite(bytes)), idFor, reader);
  } catch (error) {
    if (error instanceof NotASqliteError || error instanceof NotAJoplinExportError) fail(error.message);
    throw error;
  }
}

async function topLevelItems(root: string, rules: ImportSourceRules): Promise<ExportFile[]> {
  const inside = await realpath(root).catch(() => root);
  const names = await readdir(root).catch(() => [] as string[]);
  if (names.length > rules.maxFiles) {
    throw new ImportOutOfBoundsError(`that folder holds ${String(names.length)} files; an import reads at most ${String(rules.maxFiles)}`);
  }
  const out: ExportFile[] = [];
  let left = rules.maxUnpackedBytes;
  for (const name of names.filter((n) => /^[0-9a-f]{32}\.md$/.test(n))) {
    if (!(await isPlainFile(join(root, name), rules, inside))) continue;
    const bytes = await readFile(join(root, name)).catch(() => undefined);
    if (bytes === undefined) continue;
    left -= bytes.length;
    if (left < 0) throw new ImportOutOfBoundsError(`that folder’s notes come to more than ${sizeOf(rules.maxUnpackedBytes)}`);
    out.push({ path: name, bytes: new Uint8Array(bytes) });
  }
  return out;
}

export function jexSource(bytes: Uint8Array, idFor: ImportIdFor, rules: ImportSourceRules = IMPORT_SOURCES.joplin): ImportSource {
  let files: readonly ExportFile[];
  try {
    files = readTarTree(bytes, rules).files;
  } catch (error) {
    if (error instanceof NotATarError) fail(error.message);
    throw error;
  }
  if (!isJoplinExport(files)) fail('that archive is not a Joplin export');
  const byPath = new Map(files.map((file) => [file.path, file.bytes]));
  try {
    return joplinSource(itemsFromExport(files), idFor, {
      read: (path: string) => Promise.resolve(byPath.get(path)),
      has: (path: string) => Promise.resolve(byPath.has(path)),
    });
  } catch (error) {
    if (error instanceof NotAJoplinExportError) fail(error.message);
    throw error;
  }
}

function readsMarkdown(app: ImportSourceApp): app is 'obsidian' | 'markdown' {
  return app === 'obsidian' || app === 'markdown';
}

function obsidianSource(
  vault: Vault,
  idFor: ImportIdFor,
  reader: Pick<ImportSource, 'read' | 'has'>,
  app: 'obsidian' | 'markdown' = 'obsidian',
): ImportSource {
  const { reports, leftOut, ...journal } = readObsidian(vault, idFor, Date.now, app === 'markdown' ? MARKDOWN : OBSIDIAN);
  return { app, journal, reports, leftOut, ...reader };
}

export function isMarkdownFile(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}

export async function markdownFilesSource(paths: readonly string[], idFor: ImportIdFor, rules: ImportSourceRules = IMPORT_SOURCES.markdown): Promise<ImportSource> {
  if (paths.length > rules.maxFiles) throw new ImportOutOfBoundsError(`that is more than ${String(rules.maxFiles)} files, more than an import reads`);
  const files: VaultFile[] = [];
  const byName = new Map<string, Uint8Array>();
  let left = rules.maxUnpackedBytes;
  for (const path of paths) {
    if (!isMarkdownFile(path)) fail('only Markdown files can be chosen together: a .md file, or several');
    const info = await lstat(path).catch(() => undefined);
    if (info === undefined || !info.isFile()) fail('there is no file at that path');
    requireSize(info.size, rules);
    left -= info.size;
    if (left < 0) throw new ImportOutOfBoundsError(`those notes come to more than ${sizeOf(rules.maxUnpackedBytes)}`);
    const bytes = new Uint8Array(await readFile(path));
    const parts = path.split(/[\\/]/).filter((p) => p !== '');
    let name = parts[parts.length - 1]!;
    if (byName.has(name) && parts.length > 1) name = `${parts[parts.length - 2]!} — ${name}`;
    for (let n = 2; byName.has(name); n++) name = name.replace(/( \(\d+\))?(\.(md|markdown))$/i, ` (${String(n)})$2`);
    byName.set(name, bytes);
    const times = [info.birthtimeMs, info.mtimeMs, info.atimeMs].filter((t) => Number.isFinite(t) && t > 0).map(Math.floor);
    files.push({ path: name, size: info.size, times, bytes });
  }
  return obsidianSource({ files, folders: [] }, idFor, {
    read: (path: string) => Promise.resolve(byName.get(path)),
    has: (path: string) => Promise.resolve(byName.has(path)),
  }, 'markdown');
}

async function walkVault(root: string, rules: ImportSourceRules, withBytes: boolean): Promise<Vault> {
  const files: VaultFile[] = [];
  const folders: string[] = [];
  let left = rules.maxUnpackedBytes;
  const visit = async (relative: string): Promise<void> => {
    const names = await readdir(relative === '' ? root : join(root, relative)).catch(() => [] as string[]);
    for (const name of names.sort()) {
      const path = relative === '' ? name : `${relative}/${name}`;
      const info = await lstat(join(root, path)).catch(() => undefined);
      if (info === undefined || info.isSymbolicLink()) continue;
      if (info.isDirectory()) {
        folders.push(path);
        await visit(path);
        continue;
      }
      if (!info.isFile()) continue;
      if (files.length + 1 > rules.maxFiles) {
        throw new ImportOutOfBoundsError(`that folder holds more than ${String(rules.maxFiles)} files, more than an import reads`);
      }
      if (info.size > rules.maxFileBytes) {
        throw new ImportOutOfBoundsError(`a file in that folder is ${sizeOf(info.size)}, larger than any export holds`);
      }
      const times = [info.birthtimeMs, info.mtimeMs, info.atimeMs].filter((t) => Number.isFinite(t) && t > 0).map(Math.floor);
      const wanted = withBytes && (/\.md$/i.test(name) || path === '.obsidian/bookmarks.json');
      let bytes: Uint8Array | undefined;
      if (wanted) {
        left -= info.size;
        if (left < 0) {
          throw new ImportOutOfBoundsError(`that folder's notes come to more than ${sizeOf(rules.maxUnpackedBytes)}`);
        }
        bytes = new Uint8Array(await readFile(join(root, path)));
      }
      files.push({ path, size: info.size, times, ...(bytes === undefined ? {} : { bytes }) });
    }
  };
  await visit('');
  return { files, folders };
}

function vaultOfZip(tree: ZipTree): Vault {
  return {
    folders: tree.folders,
    files: tree.files.map((member) => ({
      path: member.path,
      size: member.bytes.length,
      times: member.modifiedAt === null ? [] : [member.modifiedAt],
      bytes: member.bytes,
    })),
  };
}

async function isPlainFile(path: string, rules: ImportSourceRules, inside: string): Promise<boolean> {
  const info = await lstat(path).catch(() => undefined);
  if (info === undefined || !info.isFile()) return false;
  const real = await realpath(path).catch(() => undefined);
  if (real === undefined || !real.startsWith(inside + sep)) return false;
  if (info.size > rules.maxFileBytes) {
    throw new ImportOutOfBoundsError(`a file in that folder is ${sizeOf(info.size)}, larger than any export holds`);
  }
  return true;
}

async function topLevelJson(root: string, rules: ImportSourceRules): Promise<ExportFile[]> {
  const inside = await realpath(root).catch(() => root);
  const names = await readdir(root).catch(() => [] as string[]);
  if (names.length > rules.maxFiles) {
    throw new ImportOutOfBoundsError(
      `that folder holds ${String(names.length)} files; an import reads at most ${String(rules.maxFiles)}`,
    );
  }
  const out: ExportFile[] = [];
  let left = rules.maxUnpackedBytes;
  for (const name of names.filter((n) => n.endsWith('.json'))) {
    if (!(await isPlainFile(join(root, name), rules, inside))) continue;
    const bytes = await readFile(join(root, name)).catch(() => undefined);
    if (bytes === undefined) continue;
    left -= bytes.length;
    if (left < 0) {
      throw new ImportOutOfBoundsError(`that folder's journal files come to more than ${sizeOf(rules.maxUnpackedBytes)}`);
    }
    out.push({ path: name, bytes: new Uint8Array(bytes) });
  }
  return out;
}

function dayOneSource(
  members: readonly ExportFile[],
  idFor: ImportIdFor,
  reader: Pick<ImportSource, 'read' | 'has'>,
): ImportSource {
  try {
    const { reports, ...journal } = readDayOne(members, idFor);
    const version = dayOneVersions(members).find((v) => !isKnownVersion('dayone-json', v));
    return {
      app: 'dayone',
      journal,
      reports,
      ...(version === undefined ? {} : { unchecked: { format: IMPORT_FORMATS['dayone-json'].name, version } }),
      ...reader,
    };
  } catch (error) {
    if (error instanceof NotADayOneExportError) throw new NotAnExportError(error.message);
    throw error;
  }
}

export function memberSource(members: readonly ExportFile[], idFor?: ImportIdFor): ImportSource {
  const byPath = new Map(members.map((file) => [file.path, file.bytes]));
  if (idFor !== undefined && !byPath.has(JOURNAL_MEMBER) && isDayOneExport(members)) {
    return dayOneSource(members, idFor, {
      read: (path: string) => Promise.resolve(byPath.get(path)),
      has: (path: string) => Promise.resolve(byPath.has(path)),
    });
  }
  const journalBytes = byPath.get(JOURNAL_MEMBER);
  if (journalBytes === undefined) {
    fail(`no ${JOURNAL_MEMBER} inside — is it a Markdown export rather than a JSON one?`);
  }
  return {
    journal: parseJournal(journalBytes),
    read: (path: string) => Promise.resolve(byPath.get(path)),
    has: (path: string) => Promise.resolve(byPath.has(path)),
  };
}

function isContained(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.startsWith('\\')) return false;
  if (/^[A-Za-z]:/u.test(path)) return false;
  return !path.split(/[\\/]/u).includes('..');
}

export function zipSource(
  bytes: Uint8Array,
  passphrase?: string,
  idFor?: ImportIdFor,
  rules: ImportSourceRules = IMPORT_SOURCES.wrenmi,
  app: ImportSourceApp = 'wrenmi',
): ImportSource {
  const tree = readZipTree(bytes, passphrase, rules);
  if (
    readsMarkdown(app) &&
    idFor !== undefined &&
    !tree.files.some((m) => m.path === JOURNAL_MEMBER) &&
    !isDayOneExport(tree.files) &&
    isObsidianVault(vaultOfZip(tree))
  ) {
    const byPath = new Map(tree.files.map((file) => [file.path, file.bytes]));
    return obsidianSource(
      vaultOfZip(tree),
      idFor,
      {
        read: (path: string) => Promise.resolve(byPath.get(path)),
        has: (path: string) => Promise.resolve(byPath.has(path)),
      },
      app,
    );
  }
  return memberSource(tree.files, idFor);
}

export async function archiveSource(
  bytes: Uint8Array,
  context: { readonly password: Uint8Array; readonly argon2id: Argon2idFn },
): Promise<ImportSource> {
  return memberSource(await decryptArchive(bytes, context));
}

const NAMES: Readonly<Record<ImportSourceApp, string>> = {
  wrenmi: `${AN_APP_NAME} export`,
  dayone: 'a Day One export',
  joplin: 'a Joplin export',
  obsidian: 'an Obsidian vault',
  markdown: 'Markdown',
};

function requireShape(app: ImportSourceApp, rules: ImportSourceRules, shape: keyof ImportSourceRules['accepts']): void {
  if (!rules.available) throw new WrongImportSourceError(`${NAMES[app]} cannot be imported yet`, null);
  if (!rules.accepts[shape]) {
    const what =
      shape === 'archive' ? 'a transfer file' : shape === 'zip' ? 'a zip' : shape === 'tar' ? 'a JEX file' : shape === 'note' ? 'a Markdown file' : 'a folder';
    throw new WrongImportSourceError(`${NAMES[app]} does not come as ${what}`, shape === 'archive' ? 'wrenmi' : null);
  }
}

function requireSize(size: number, rules: ImportSourceRules): void {
  if (size > rules.maxFileBytes) {
    throw new ImportOutOfBoundsError(`that file is ${sizeOf(size)}, larger than an import reads (${sizeOf(rules.maxFileBytes)})`);
  }
}

export async function openImportSource(
  path: string,
  context: {
    readonly app: ImportSourceApp;
    readonly password: Uint8Array;
    readonly argon2id: Argon2idFn;
    readonly idFor?: ImportIdFor;
  },
): Promise<ImportSource> {
  const { app } = context;
  const rules = IMPORT_SOURCES[app];
  const info = await stat(path).catch(() => undefined);
  if (info === undefined) fail('there is nothing at that path');

  let source: ImportSource;
  if (info.isDirectory()) {
    requireShape(app, rules, 'folder');
    source = await folderSource(path, context.idFor, rules, app, fromUtf8(context.password));
  } else {
    requireSize(info.size, rules);
    if (isMarkdownFile(path)) {
      requireShape(app, rules, 'note');
      if (context.idFor === undefined) fail('Markdown needs a journal to import into');
      return await markdownFilesSource([path], context.idFor, rules);
    }
    const bytes = new Uint8Array(await readFile(path));
    if (looksLikeArchive(bytes)) {
      requireShape(app, rules, 'archive');
      source = await archiveSource(bytes, context);
    } else if (app === 'joplin' && !looksLikeTar(bytes)) {
      requireShape(app, rules, 'zip');
      if (context.idFor === undefined) fail('a Joplin export needs a journal to import into');
      try {
        source = await joplinZipSource(bytes, fromUtf8(context.password), context.idFor, rules);
      } catch (error) {
        if (!(error instanceof NotAnExportError)) throw error;
        source = zipSource(bytes, fromUtf8(context.password), context.idFor, IMPORT_SOURCES.wrenmi, 'wrenmi');
      }
    } else if (looksLikeTar(bytes)) {
      requireShape(app, rules, 'tar');
      if (context.idFor === undefined) fail('a Joplin export needs a journal to import into');
      source = jexSource(bytes, context.idFor, rules);
    } else {
      requireShape(app, rules, 'zip');
      source = zipSource(bytes, fromUtf8(context.password), context.idFor, rules, app);
    }
  }
  const found = source.app ?? 'wrenmi';
  if (found !== app) throw new WrongImportSourceError(`that is ${NAMES[found]}, not ${NAMES[app]}`, found);
  checkJournal(source.journal, rules);
  return source;
}

export function combineSources(sources: readonly ImportSource[], rules: ImportSourceRules): ImportSource {
  if (sources.length === 1) return sources[0]!;
  const prefix = (i: number, path: string): string => `${String(i)}/${path}`;
  const split = (path: string): { source: ImportSource; path: string } | undefined => {
    const at = path.indexOf('/');
    const index = Number(path.slice(0, at));
    const source = Number.isInteger(index) ? sources[index] : undefined;
    return source === undefined ? undefined : { source, path: path.slice(at + 1) };
  };

  const notebooks = new Map<string, ImportNotebook>();
  const fields = new Map<string, ImportField>();
  const pins: ImportPinItem[] = [];
  const entries = new Map<string, ImportEntry>();
  const attachments = new Map<string, ImportAttachment>();
  const reports = new Map<string, DayOneEntryReport>();
  let leftOut: VaultLeftOut | undefined;
  let joplinLeftOut: JoplinLeftOut | undefined;
  sources.forEach((source, i) => {
    if (source.joplinLeftOut !== undefined) {
      const was = joplinLeftOut ?? { encrypted: 0, unused: 0, files: 0, revisions: 0, pages: 0, emptyTags: 0 };
      joplinLeftOut = Object.fromEntries(Object.entries(was).map(([k, n]) => [k, n + source.joplinLeftOut![k as keyof JoplinLeftOut]])) as unknown as JoplinLeftOut;
    }
    if (source.leftOut !== undefined) {
      const was = leftOut ?? { settings: 0, canvas: 0, other: 0, bookmarks: 0, embeds: 0 };
      leftOut = Object.fromEntries(Object.entries(was).map(([k, n]) => [k, n + source.leftOut![k as keyof VaultLeftOut]])) as unknown as VaultLeftOut;
    }
    for (const notebook of source.journal.notebooks) if (!notebooks.has(notebook.id)) notebooks.set(notebook.id, notebook);
    for (const field of source.journal.fields ?? []) if (!fields.has(field.id)) fields.set(field.id, field);
    pins.push(...(source.journal.pins ?? []));
    for (const entry of source.journal.entries) {
      const id = Array.from(entry.docId, (b) => b.toString(16).padStart(2, '0')).join('');
      if (!entries.has(id)) entries.set(id, entry);
    }
    for (const attachment of source.journal.attachments) {
      if (!attachments.has(attachment.id)) attachments.set(attachment.id, { ...attachment, path: prefix(i, attachment.path) });
    }
    for (const [id, report] of source.reports ?? []) if (!reports.has(id)) reports.set(id, report);
  });

  const unchecked = sources.find((source) => source.unchecked !== undefined)?.unchecked;
  const combined: ImportSource = {
    ...(sources[0]!.app === undefined ? {} : { app: sources[0]!.app }),
    journal: {
      exportedAt: null,
      notebooks: [...notebooks.values()],
      ...(fields.size > 0 ? { fields: [...fields.values()] } : {}),
      ...(pins.length > 0 ? { pins } : {}),
      entries: [...entries.values()],
      attachments: [...attachments.values()],
    },
    ...(reports.size > 0 ? { reports } : {}),
    ...(leftOut !== undefined ? { leftOut } : {}),
    ...(joplinLeftOut !== undefined ? { joplinLeftOut } : {}),
    ...(unchecked !== undefined ? { unchecked } : {}),
    read: async (path) => {
      const found = split(path);
      return found === undefined ? undefined : await found.source.read(found.path);
    },
    has: async (path) => {
      const found = split(path);
      return found === undefined ? false : await found.source.has(found.path);
    },
  };
  checkJournal(combined.journal, rules);
  return combined;
}

async function isTarFile(path: string): Promise<boolean> {
  const file = await open(path, 'r').catch(() => undefined);
  if (file === undefined) return false;
  try {
    const first = new Uint8Array(512);
    const { bytesRead } = await file.read(first, 0, 512, 0);
    return looksLikeTar(first.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
}

function looksLikeArchive(bytes: Uint8Array): boolean {
  if (bytes.length < ARCHIVE_MAGIC.length) return false;
  for (let i = 0; i < ARCHIVE_MAGIC.length; i++) {
    if (bytes[i] !== ARCHIVE_MAGIC[i]) return false;
  }
  return true;
}

export type ImportSourceKind =
  | 'archive'
  | 'json'
  | 'dayone'
  | 'obsidian'
  | 'joplin'
  | 'joplin-encrypted'
  | 'markdown'
  | 'locked-zip'
  | 'too-large'
  | 'unknown';

export interface ImportIdentity {
  readonly kind: ImportSourceKind;
  readonly needsPassword: boolean;
  readonly app: ImportSourceApp | null;
  readonly accepted: boolean;
}

const APP_OF: Readonly<Record<ImportSourceKind, ImportSourceApp | null>> = {
  archive: 'wrenmi',
  json: 'wrenmi',
  'locked-zip': 'wrenmi',
  dayone: 'dayone',
  obsidian: 'obsidian',
  joplin: 'joplin',
  'joplin-encrypted': 'joplin',
  markdown: 'markdown',
  'too-large': null,
  unknown: null,
};

export async function identifyImportSource(path: string, app: ImportSourceApp = 'wrenmi'): Promise<ImportIdentity> {
  const rules = IMPORT_SOURCES[app];
  const kind = await kindOf(path, rules, app);
  const info = await stat(path).catch(() => undefined);
  const shape =
    info?.isDirectory() === true
      ? 'folder'
      : kind === 'archive'
        ? 'archive'
        : info?.isFile() === true && isMarkdownFile(path)
          ? 'note'
          : (await isTarFile(path))
            ? 'tar'
            : 'zip';
  const whose =
    kind === 'locked-zip' && readsMarkdown(app)
      ? null
      : (kind === 'obsidian' || kind === 'markdown') && readsMarkdown(app)
        ? app
        : APP_OF[kind];
  return {
    kind,
    needsPassword: kind === 'archive' || kind === 'locked-zip' || kind === 'joplin-encrypted',
    app: whose,
    accepted: rules.available && rules.accepts[shape],
  };
}

function looksLikeVault(vault: Vault, app: ImportSourceApp): boolean {
  const own = [...vault.folders, ...vault.files.map((f) => f.path)].some((p) => /(^|\/)\.obsidian(\/|$)/.test(p));
  return own || (app === 'obsidian' && isObsidianVault(vault));
}

async function kindOf(path: string, rules: ImportSourceRules, app: ImportSourceApp): Promise<ImportSourceKind> {
  const info = await stat(path).catch(() => undefined);
  if (info === undefined) return 'unknown';
  if (info.isFile() && isMarkdownFile(path)) return info.size > rules.maxFileBytes ? 'too-large' : 'markdown';
  try {
    if (info.isDirectory()) {
      if (await isPlainFile(join(path, JOURNAL_MEMBER), rules, await realpath(path))) return 'json';
      if (isDayOneExport(await topLevelJson(path, rules))) return 'dayone';
      const names = await readdir(path).catch(() => [] as string[]);
      if (isJoplinProfile(names)) return 'joplin';
      const items = await topLevelItems(path, rules);
      if (items.length > 0 && names.includes(SYNC_INFO) && readSyncInfo(await readFile(join(path, SYNC_INFO)).catch(() => undefined)) !== null) {
        return syncNeedsPassword(items) ? 'joplin-encrypted' : 'joplin';
      }
      if (isJoplinExport(items)) return 'joplin';
      const inner = app === 'joplin' ? await soleFolder(path, names) : null;
      if (inner !== null) return await kindOf(join(path, inner), rules, app);
      if (looksLikeVault(await walkVault(path, rules, false), app)) return 'obsidian';
      return 'markdown';
    }
    if (info.size > rules.maxFileBytes) return 'too-large';

    const bytes = new Uint8Array(await readFile(path));
    if (looksLikeArchive(bytes)) return 'archive';
    if (looksLikeTar(bytes)) return isJoplinExport(readTarTree(bytes, rules).files) ? 'joplin' : 'unknown';
    const tree = readZipTree(bytes, undefined, rules);
    const members = tree.files;
    if (members.some((member) => member.path === JOURNAL_MEMBER)) return 'json';
    if (isDayOneExport(members)) return 'dayone';
    const joplin = joplinZipFiles(members);
    const items = joplin.filter((f) => /^[0-9a-f]{32}\.md$/.test(f.path));
    if (items.length > 0 && readSyncInfo(joplin.find((f) => f.path === SYNC_INFO)?.bytes) !== null) {
      return syncNeedsPassword(items) ? 'joplin-encrypted' : 'joplin';
    }
    if (isJoplinExport(items)) return 'joplin';
    if (looksLikeVault(vaultOfZip(tree), app)) return 'obsidian';
    if (members.some((member) => member.path.endsWith('.md'))) return 'markdown';
    return 'unknown';
  } catch (error) {
    if (error instanceof LockedZipError) return 'locked-zip';
    if (error instanceof ImportOutOfBoundsError) return 'too-large';
    return 'unknown';
  }
}
