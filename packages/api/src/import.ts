import { randomFillSync } from 'node:crypto';

import {
  attachmentIdsIn,
  audioMediaTypeOf,
  documentMediaTypeOf,
  documentFrom,
  hex,
  repointAttachment,
  repointLinks,
  encodeState,
  fieldValuesOf,
  textOf,
  utf8,
  withFieldValues,
  type StoredFieldValue,
} from '@wrenmi/core';

import { FieldError, MAX_FIELDS, MAX_NOTEBOOK_DEPTH, cleanDetails } from '@wrenmi/db';
import type { BlobRepository, EntryRepository, FieldRepository, FieldType, IconRepository, NotebookRepository, PinRepository } from '@wrenmi/db';

import { destroyEntry } from './empty-trash.js';
import type { ImportRunEntry, ImportRunLog, ImportSourceName } from './import-runs.js';
import type { ImportField, ImportNotebook, ImportSource } from './import-source.js';
import { APP_NAME } from '@wrenmi/api-contract';

export const IMPORT_FILL_CEILING = 0.8;

export const ROTATION_CEILING = 0.31;

export interface VaultCapacity {
  readonly usedBytes: number;
  readonly regionBytes: number;
  readonly maxAttachmentBytes: number;
  readonly boundBy: 'wal' | 'database';
}

export interface ImportContext {
  readonly entries: EntryRepository;
  readonly blobs: BlobRepository;
  readonly notebooks: NotebookRepository;
  readonly nowMs: () => number;
  readonly capacity: () => VaultCapacity;
  readonly runs?: ImportRunLog;
  readonly fields?: FieldRepository;
  readonly pins?: PinRepository;
  readonly icons?: IconRepository;
}

export type FieldChoice =
  | { readonly kind: 'new' }
  | { readonly kind: 'into'; readonly fieldId: string }
  | { readonly kind: 'leave' }
  | { readonly kind: 'pin' };

export interface ReviewedField {
  readonly id: string;
  readonly name: string;
  readonly type: FieldType;
  readonly options: readonly string[];
  readonly entries: number;
  readonly match: { readonly fieldId: string; readonly name: string; readonly same: boolean } | null;
  readonly pins: boolean;
}

function reviewFields(source: ImportSource, context: ImportContext): ReviewedField[] {
  const here = context.fields?.list() ?? [];
  return (source.journal.fields ?? []).map((field) => {
    const same = here.find((f) => hex(f.fieldId) === field.id);
    const doing = field.role === undefined ? undefined : here.find((f) => f.role === field.role && f.type === field.type);
    const named = here.find((f) => f.type === field.type && f.name.toLocaleLowerCase() === field.name.toLocaleLowerCase());
    const match = same ?? doing ?? named;
    return {
      id: field.id,
      name: field.name,
      type: field.type,
      options: field.options,
      entries: source.journal.entries.filter((e) => Object.hasOwn(fieldValuesOf(e.bodyState), field.id)).length,
      match: match === undefined ? null : { fieldId: hex(match.fieldId), name: match.name, same: same !== undefined },
      pins: field.pins === true,
    };
  });
}

interface FieldTarget {
  readonly to: string | null;
  readonly make: (ImportField & { readonly fieldId: Uint8Array }) | null;
  readonly pins?: true;
}

function resolveFields(source: ImportSource, context: ImportContext, choices: ReadonlyMap<string, FieldChoice> | undefined): Map<string, FieldTarget> {
  const out = new Map<string, FieldTarget>();
  const repo = context.fields;
  if (repo === undefined) return out;
  const here = repo.list();
  const names = new Set(here.map((f) => f.name.toLocaleLowerCase()));
  const reviewed = new Map(reviewFields(source, context).map((f) => [f.id, f]));
  let making = 0;
  for (const field of source.journal.fields ?? []) {
    const review = reviewed.get(field.id)!;
    const choice: FieldChoice =
      choices?.get(field.id) ??
      (field.pins === true ? { kind: 'pin' } : review.match === null ? { kind: 'new' } : { kind: 'into', fieldId: review.match.fieldId });
    if (choice.kind === 'pin') {
      if (field.pins !== true) throw new FieldError('no-such-field');
      out.set(field.id, { to: null, make: null, pins: true });
      continue;
    }
    if (choice.kind === 'leave') {
      out.set(field.id, { to: null, make: null });
      continue;
    }
    if (choice.kind === 'into') {
      const target = here.find((f) => hex(f.fieldId) === choice.fieldId);
      if (target === undefined) throw new FieldError('no-such-field');
      if (target.type !== field.type) throw new FieldError('in-use');
      out.set(field.id, { to: choice.fieldId, make: null });
      continue;
    }
    if (here.some((f) => hex(f.fieldId) === field.id)) {
      out.set(field.id, { to: field.id, make: null });
      continue;
    }
    const fieldId = repo.known(unhexId(field.id)) ? randomFillSync(new Uint8Array(16)) : unhexId(field.id);
    let name = field.name;
    for (let n = 2; names.has(name.toLocaleLowerCase()); n += 1) name = `${field.name} (${String(n)})`;
    names.add(name.toLocaleLowerCase());
    making += 1;
    out.set(field.id, { to: hex(fieldId), make: { ...field, name, fieldId } });
  }
  if (making > 0 && here.length + making > MAX_FIELDS) throw new FieldError('too-many');
  return out;
}

function unhexId(id: string): Uint8Array {
  return Uint8Array.from(id.match(/../g) ?? [], (b) => parseInt(b, 16));
}

function remapFields(body: Uint8Array, targets: ReadonlyMap<string, FieldTarget>): Uint8Array | null {
  if (targets.size === 0) return null;
  const patch: Record<string, StoredFieldValue | null> = {};
  for (const [from, value] of Object.entries(fieldValuesOf(body))) {
    const target = targets.get(from);
    if (target === undefined || target.to === from) continue;
    patch[from] = null;
    if (target.to !== null) patch[target.to] = value;
  }
  return Object.keys(patch).length === 0 ? null : withFieldValues(body, patch);
}

export interface PlannedAttachment {
  readonly id: string;
  readonly byteLength: number;
  readonly verdict: 'import' | 'already-here' | 'missing-from-source' | 'no-room';
}

export interface ImportPlan {
  readonly entriesNew: number;
  readonly notebooksNew: number;
  readonly notebooksFlattened: number;
  readonly tree: readonly RebuiltNotebook[];
  readonly entriesExisting: number;
  readonly entryBytes: number;
  readonly entriesFit: boolean;
  readonly attachments: readonly PlannedAttachment[];
  readonly attachmentBytesToWrite: number;
  readonly attachmentsMissing: number;
  readonly attachmentsWithoutRoom: number;
  readonly fillAfter: number;
  readonly losesRotation: boolean;
}

export interface ImportReport {
  readonly entriesWritten: number;
  readonly entriesReplaced: number;
  readonly entriesCopied: number;
  readonly notebookTitle: string | null;
  readonly notebooksCreated: number;
  readonly fieldsCreated: number;
  readonly entriesSkipped: number;
  readonly attachmentsWritten: number;
  readonly attachmentsMissing: number;
  readonly attachmentsWithoutRoom: number;
  readonly fillAfter: number;
  readonly losesRotation: boolean;
  readonly runId: string | null;
}

export class ImportTooLargeError extends Error {
  constructor(
    readonly needed: number,
    readonly available: number,
  ) {
    super(
      `this import needs ${String(needed)} bytes for its entries and this vault has ${String(available)}`,
    );
  }
}

function blobIdBytes(hexId: string): Uint8Array | null {
  if (!/^(?:[0-9a-f]{2}){16}$/u.test(hexId)) return null;
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) bytes[i] = parseInt(hexId.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function hasBlob(context: ImportContext, hexId: string): boolean {
  const bytes = blobIdBytes(hexId);
  return bytes !== null && context.blobs.get(bytes) !== null;
}

function entryCost(bodyState: Uint8Array, title: string): number {
  return bodyState.length + utf8(title).length + 512;
}

const MAX_NOTEBOOK_TITLE = 1024;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const SOURCE_NAMES: Readonly<Record<ImportSourceName, string>> = {
  wrenmi: APP_NAME,
  dayone: 'Day One',
  obsidian: 'Obsidian',
  joplin: 'Joplin',
  markdown: 'Markdown',
};

export function importNotebookName(ms: number, source?: ImportSourceName): string {
  const at = new Date(ms);
  const two = (n: number): string => String(n).padStart(2, '0');
  const from = source === undefined ? '' : `from ${SOURCE_NAMES[source]} `;
  return (
    `Imported ${from}${String(at.getDate())} ${MONTHS[at.getMonth()] ?? ''} ${String(at.getFullYear())}, ` +
    `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`
  );
}

export interface RebuiltNotebook {
  readonly sourceId: string;
  readonly title: string;
  readonly parentSourceId: string | null;
  readonly flattened: boolean;
}

export function treeToRebuild(
  notebooks: readonly ImportNotebook[],
  wanted: 'all' | ReadonlySet<string>,
): RebuiltNotebook[] {
  const byId = new Map(notebooks.map((n) => [n.id, n]));

  const cycles = (id: string): boolean => {
    const seen = new Set<string>();
    let at = byId.get(id);
    while (at !== undefined) {
      if (seen.has(at.id)) return true;
      seen.add(at.id);
      at = at.parentId === null ? undefined : byId.get(at.parentId);
    }
    return false;
  };
  const parentOf = (n: ImportNotebook): ImportNotebook | undefined =>
    n.parentId === null || cycles(n.id) ? undefined : byId.get(n.parentId);

  const chainOf = (id: string): ImportNotebook[] => {
    const chain: ImportNotebook[] = [];
    for (let at = byId.get(id); at !== undefined; at = parentOf(at)) chain.unshift(at);
    return chain;
  };

  const room = MAX_NOTEBOOK_DEPTH - 1;

  const included = new Set<string>();
  for (const id of wanted === 'all' ? byId.keys() : wanted) {
    const chain = chainOf(id);
    const hangsFrom = chain.length <= room ? chain : [...chain.slice(0, room - 1), chain[chain.length - 1]!];
    for (const link of hangsFrom) included.add(link.id);
  }

  const rebuilt: (RebuiltNotebook & { readonly level: number })[] = [];
  for (const id of included) {
    const chain = chainOf(id);
    if (chain.length <= room) {
      rebuilt.push({
        sourceId: id,
        title: chain[chain.length - 1]!.title,
        parentSourceId: chain.length >= 2 ? chain[chain.length - 2]!.id : null,
        flattened: false,
        level: chain.length,
      });
      continue;
    }
    rebuilt.push({
      sourceId: id,
      title: chain
        .slice(room - 1)
        .map((n) => n.title)
        .join(' / ')
        .slice(0, MAX_NOTEBOOK_TITLE),
      parentSourceId: room >= 2 ? chain[room - 2]!.id : null,
      flattened: true,
      level: room,
    });
  }
  return rebuilt
    .sort((a, b) => a.level - b.level)
    .map((n) => ({
      sourceId: n.sourceId,
      title: n.title,
      parentSourceId: n.parentSourceId,
      flattened: n.flattened,
    }));
}

function notebooksOfNewEntries(source: ImportSource, context: ImportContext): Set<string> {
  const ids = new Set<string>();
  for (const entry of source.journal.entries) {
    if (entry.notebookId === null) continue;
    if (context.entries.get(entry.docId) === null) ids.add(entry.notebookId);
  }
  return ids;
}

const NOTEBOOK_COST = 512;

function neededIds(
  source: ImportSource,
  context: ImportContext,
  chosen: (entry: ImportSource['journal']['entries'][number]) => boolean = () => true,
  rewritten: (entry: ImportSource['journal']['entries'][number]) => boolean = () => false,
): Set<string> {
  const needed = new Set<string>();

  for (const entry of source.journal.entries) {
    const existing = context.entries.get(entry.docId);
    if (existing !== null && rewritten(entry)) {
      for (const id of entry.attachments) needed.add(id);
      for (const id of attachmentIdsIn(entry.bodyState)) needed.add(id);
    }
    if (existing === null) {
      if (!chosen(entry)) continue;
      for (const id of entry.attachments) needed.add(id);
      for (const id of attachmentIdsIn(entry.bodyState)) needed.add(id);
      continue;
    }
    for (const id of attachmentIdsIn(existing.bodyState)) {
        if (!hasBlob(context, id)) needed.add(id);
    }
  }
  return needed;
}

export function entryDiffers(
  inFile: { readonly title: string; readonly bodyState: Uint8Array; readonly tags: readonly string[] },
  here: { readonly title: string; readonly bodyState: Uint8Array; readonly tags: readonly string[] },
): boolean {
  if (inFile.title !== here.title) return true;
  const tags = (list: readonly string[]): string => [...list].sort().join('\u0000');
  if (tags(inFile.tags) !== tags(here.tags)) return true;
  if (attachmentIdsIn(inFile.bodyState).length !== attachmentIdsIn(here.bodyState).length) return true;
  return textOf(documentFrom(inFile.bodyState)) !== textOf(documentFrom(here.bodyState));
}

export interface ImportSelection {
  readonly entries: ReadonlySet<string>;
  readonly notebooks: ReadonlySet<string>;
  readonly attachments: ReadonlySet<string>;
  readonly replace?: ReadonlySet<string>;
  readonly copy?: ReadonlySet<string>;
  readonly fields?: ReadonlyMap<string, FieldChoice>;
  readonly leaveOutTags?: ReadonlySet<string>;
}

export interface ReviewedTag {
  readonly name: string;
  readonly entries: number;
  readonly noise: boolean;
}

export function looksLikeNoise(tag: string): boolean {
  if (/^\d+$/u.test(tag)) return true;
  return /^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu.test(tag) && /\d/u.test(tag);
}

function newTags(source: ImportSource, context: ImportContext): ReviewedTag[] {
  const here = new Set([...context.entries.tags(), ...context.blobs.filesByTag().keys()].map((t) => t.toLocaleLowerCase()));
  const counted = new Map<string, { name: string; entries: number }>();
  for (const entry of source.journal.entries) {
    for (const name of new Set(entry.tags)) {
      const folded = name.toLocaleLowerCase();
      if (here.has(folded)) continue;
      const at = counted.get(folded) ?? { name, entries: 0 };
      at.entries++;
      counted.set(folded, at);
    }
  }
  return [...counted.values()]
    .map((t) => ({ ...t, noise: looksLikeNoise(t.name) }))
    .sort((a, b) => b.entries - a.entries || a.name.localeCompare(b.name));
}

export interface ReviewedEntry {
  readonly id: string;
  readonly title: string;
  readonly notebookId: string | null;
  readonly byteLength: number;
  readonly alreadyHere: boolean;
  readonly changed: boolean;
  readonly hereTitle: string | null;
  readonly updatedAt: number;
  readonly hereUpdatedAt: number | null;
  readonly trashed: boolean;
  readonly kept: Readonly<Record<string, number>>;
  readonly unsupported: { readonly video: number; readonly audio: number; readonly pdf: number };
}

export interface ReviewedAttachment {
  readonly id: string;
  readonly mediaType: string;
  readonly byteLength: number;
  readonly state: 'new' | 'already-here' | 'missing' | 'too-large';
  readonly entries: readonly string[];
  readonly fills: boolean;
}

export interface ImportReview {
  readonly notebooks: readonly ImportNotebook[];
  readonly fields: readonly ReviewedField[];
  readonly tags: readonly ReviewedTag[];
  readonly entries: readonly ReviewedEntry[];
  readonly attachments: readonly ReviewedAttachment[];
  readonly room: {
    readonly usedBytes: number;
    readonly ceilingBytes: number;
    readonly regionBytes: number;
    readonly rotationBytes: number;
    readonly notebookBytes: number;
  };
}

export async function reviewImport(source: ImportSource, context: ImportContext): Promise<ImportReview> {
  const capacity = context.capacity();
  const entries: ReviewedEntry[] = source.journal.entries.map((entry) => {
    const here = context.entries.get(entry.docId);
    const changed = here !== null && entryDiffers(entry, here);
    const report = source.reports?.get(hex(entry.docId));
    const kept: Record<string, number> = {};
    for (const [reason, count] of Object.entries(report?.kept ?? {})) if (count !== undefined && count > 0) kept[reason] = count;
    return {
      id: hex(entry.docId),
      kept,
      unsupported: { ...(report?.unsupported ?? { video: 0, audio: 0, pdf: 0 }) },
      title: entry.title,
      notebookId: entry.notebookId,
      byteLength: entryCost(entry.bodyState, entry.title),
      alreadyHere: here !== null && !changed,
      changed,
      hereTitle: changed && here.title !== entry.title ? here.title : null,
      updatedAt: entry.updatedAt,
      hereUpdatedAt: changed ? here.updatedAt : null,
      trashed: entry.deletedAt !== null,
    };
  });
  const changedIds = new Set(entries.filter((e) => e.changed).map((e) => e.id));

  const shownBy = new Map<string, string[]>();
  for (const entry of source.journal.entries) {
    for (const id of new Set([...entry.attachments, ...attachmentIdsIn(entry.bodyState)])) {
      const list = shownBy.get(id) ?? [];
      list.push(hex(entry.docId));
      shownBy.set(id, list);
    }
  }

  const byId = new Map(source.journal.attachments.map((a) => [a.id, a]));
  const attachments: ReviewedAttachment[] = [];
  const listed = new Set([
    ...neededIds(source, context, () => true, (entry) => changedIds.has(hex(entry.docId))),
    ...shownBy.keys(),
  ]);
  for (const id of listed) {
    const described = byId.get(id);
    const shown = shownBy.get(id) ?? [];
    const fills = source.journal.entries.some((entry) => {
      const existing = context.entries.get(entry.docId);
      return existing !== null && !hasBlob(context, id) && attachmentIdsIn(existing.bodyState).includes(id);
    });
    const base = { id, mediaType: described?.mediaType ?? '', entries: shown, fills };
    const bytes = described === undefined ? undefined : await source.read(described.path);
    if (described === undefined || bytes === undefined) {
      attachments.push({ ...base, byteLength: described?.byteLength ?? 0, state: 'missing' });
      continue;
    }
    if (hasBlob(context, id) || context.blobs.holds(bytes)) {
      attachments.push({ ...base, byteLength: bytes.length, state: 'already-here' });
      continue;
    }
    attachments.push({
      ...base,
      byteLength: bytes.length,
      state: bytes.length > capacity.maxAttachmentBytes ? 'too-large' : 'new',
    });
  }

  return {
    notebooks: source.journal.notebooks,
    fields: reviewFields(source, context),
    tags: newTags(source, context),
    entries,
    attachments,
    room: {
      usedBytes: capacity.usedBytes,
      ceilingBytes: ceilingBytes(capacity),
      regionBytes: capacity.regionBytes,
      rotationBytes: Math.floor(capacity.regionBytes * ROTATION_CEILING),
      notebookBytes: NOTEBOOK_COST,
    },
  };
}

export async function planImport(
  source: ImportSource,
  context: ImportContext,
): Promise<ImportPlan> {
  const capacity = context.capacity();
  const needed = neededIds(source, context);

  let entriesNew = 0;
  let entriesExisting = 0;
  let entryBytes = 0;
  for (const entry of source.journal.entries) {
    if (context.entries.get(entry.docId) !== null) {
      entriesExisting++;
      continue;
    }
    entriesNew++;
    entryBytes += entryCost(entry.bodyState, entry.title);
  }

  const tree =
    entriesNew === 0
      ? []
      : treeToRebuild(
          source.journal.notebooks,
          entriesExisting === 0 ? 'all' : notebooksOfNewEntries(source, context),
        );
  if (entriesNew > 0) entryBytes += NOTEBOOK_COST * (tree.length + 1);

  const entriesFit = entryBytes <= capacity.maxAttachmentBytes + capacity.regionBytes && entryBytes <= Math.max(0, ceilingBytes(capacity) - capacity.usedBytes);

  const byId = new Map(source.journal.attachments.map((a) => [a.id, a]));
  const planned: PlannedAttachment[] = [];
  let projected = capacity.usedBytes + entryBytes;
  let toWrite = 0;
  let missing = 0;
  let withoutRoom = 0;

  for (const id of needed) {
    const described = byId.get(id);
    if (described === undefined || !(await source.has(described.path))) {
      planned.push({ id, byteLength: described?.byteLength ?? 0, verdict: 'missing-from-source' });
      missing++;
      continue;
    }
    if (hasBlob(context, id)) {
      planned.push({ id, byteLength: described.byteLength, verdict: 'already-here' });
      continue;
    }
    const cost = described.byteLength;
    const fitsCeiling = projected + cost <= ceilingBytes(capacity);
    const fitsWal = cost <= capacity.maxAttachmentBytes;
    if (!fitsCeiling || !fitsWal) {
      planned.push({ id, byteLength: cost, verdict: 'no-room' });
      withoutRoom++;
      continue;
    }
    planned.push({ id, byteLength: cost, verdict: 'import' });
    projected += cost;
    toWrite += cost;
  }

  const fillAfter = capacity.regionBytes === 0 ? 0 : projected / capacity.regionBytes;
  return {
    entriesNew,
    notebooksNew: tree.length,
    notebooksFlattened: tree.filter((n) => n.flattened).length,
    tree,
    entriesExisting,
    entryBytes,
    entriesFit,
    attachments: planned,
    attachmentBytesToWrite: toWrite,
    attachmentsMissing: missing,
    attachmentsWithoutRoom: withoutRoom,
    fillAfter,
    losesRotation: crossesRotation(capacity, fillAfter),
  };
}

function chosenTree(source: ImportSource, context: ImportContext, selection: ImportSelection): RebuiltNotebook[] {
  const ids = new Set<string>();
  for (const id of selection.notebooks) ids.add(id);
  for (const entry of source.journal.entries) {
    if (entry.notebookId === null) continue;
    const id = hex(entry.docId);
    const here = context.entries.get(entry.docId) !== null;
    if ((!here && selection.entries.has(id)) || (here && selection.copy?.has(id) === true)) {
      ids.add(entry.notebookId);
    }
  }
  return ids.size === 0 ? [] : treeToRebuild(source.journal.notebooks, ids);
}

export async function commitImport(
  source: ImportSource,
  context: ImportContext,
  selection?: ImportSelection,
): Promise<ImportReport> {
  const opening = context.capacity();
  const plan = await planImport(source, context);
  if (!plan.entriesFit) {
    throw new ImportTooLargeError(plan.entryBytes, Math.max(0, ceilingBytes(opening) - opening.usedBytes));
  }

  const chosenEntry = (entry: ImportSource['journal']['entries'][number]): boolean =>
    selection === undefined || selection.entries.has(hex(entry.docId));
  const leftOutTags = new Set([...(selection?.leaveOutTags ?? [])].map((t) => t.toLocaleLowerCase()));
  const tagsOf = (tags: readonly string[]): string[] => tags.filter((t) => !leftOutTags.has(t.toLocaleLowerCase()));
  const resolutionOf = (entry: ImportSource['journal']['entries'][number]): 'replace' | 'copy' | 'keep' => {
    if (selection === undefined) return 'keep';
    const id = hex(entry.docId);
    const wanted = selection.replace?.has(id) === true ? 'replace' : selection.copy?.has(id) === true ? 'copy' : 'keep';
    if (wanted === 'keep') return 'keep';
    const here = context.entries.get(entry.docId);
    return here !== null && entryDiffers(entry, here) ? wanted : 'keep';
  };
  const needed =
    selection === undefined
      ? null
      : neededIds(source, context, chosenEntry, (entry) => resolutionOf(entry) !== 'keep');
  const sourceFiles = new Map(source.journal.attachments.map((a) => [a.id, a]));
  const bytesOf = async (id: string): Promise<Uint8Array | undefined> => {
    const described = sourceFiles.get(id);
    return described === undefined ? undefined : await source.read(described.path);
  };
  const tree = selection === undefined ? plan.tree : chosenTree(source, context, selection);
  if (selection !== undefined) {
    let bytes = 0;
    let writesAny = tree.length > 0;
    for (const entry of source.journal.entries) {
      const here = context.entries.get(entry.docId) !== null;
      if (here ? resolutionOf(entry) === 'keep' : !chosenEntry(entry)) continue;
      bytes += entryCost(entry.bodyState, entry.title);
      if (!here || resolutionOf(entry) === 'copy') writesAny = true;
    }
    if (writesAny) bytes += NOTEBOOK_COST * (tree.length + 1);
    for (const id of needed ?? []) {
      if (!selection.attachments.has(id) || hasBlob(context, id)) continue;
      const found = await bytesOf(id);
      if (found === undefined || context.blobs.holds(found)) continue;
      bytes += found.length;
    }
    const room = Math.max(0, ceilingBytes(opening) - opening.usedBytes);
    if (bytes > room) throw new ImportTooLargeError(bytes, room);
  }

  const fieldTargets = resolveFields(source, context, selection?.fields);
  const fieldsMade: Uint8Array[] = [];
  const madeYet = new Set<string>();
  const withFields = (body: Uint8Array): Uint8Array => {
    const moved = remapFields(body, fieldTargets) ?? body;
    for (const fieldId of Object.keys(fieldValuesOf(moved))) {
      const make = [...fieldTargets.values()].find((t) => t.to === fieldId)?.make ?? null;
      if (make === null || madeYet.has(fieldId)) continue;
      context.fields!.create({
        fieldId: make.fieldId,
        name: make.name,
        type: make.type,
        options: make.options,
        scope: { kind: 'all' },
        ...(make.role === undefined ? {} : { role: make.role }),
        ...(make.showName === true ? { showName: true } : {}),
        ...(make.icon === undefined ? {} : { icon: make.icon }),
      });
      madeYet.add(fieldId);
      fieldsMade.push(make.fieldId);
    }
    return moved;
  };

  const relinked = new Map<string, string>();
  let attachmentsWritten = 0;
  let missing = 0;
  let withoutRoom = 0;

  const byId = new Map(source.journal.attachments.map((a) => [a.id, a]));
  const candidates: readonly PlannedAttachment[] =
    needed === null
      ? plan.attachments
      : [...needed].map((id) => ({
          id,
          byteLength: byId.get(id)?.byteLength ?? 0,
          verdict: hasBlob(context, id) ? 'already-here' : byId.has(id) ? 'import' : 'missing-from-source',
        }));
  for (const planned of candidates) {
    if (planned.verdict === 'already-here') continue;
    if (planned.verdict === 'missing-from-source') {
      missing++;
      continue;
    }
    const described = byId.get(planned.id);
    if (described === undefined) {
      missing++;
      continue;
    }
    const bytes = await source.read(described.path);
    if (bytes === undefined) {
      missing++;
      continue;
    }

    const here = context.blobs.holds(bytes);
    if (!here && selection !== undefined && !selection.attachments.has(planned.id)) continue;
    const now = context.capacity();
    const fits =
      here || (bytes.length <= now.maxAttachmentBytes && now.usedBytes + bytes.length <= ceilingBytes(now));
    if (!fits) {
      withoutRoom++;
      continue;
    }
    const heard = described.mediaType.startsWith('audio/') ? audioMediaTypeOf(bytes) : null;
    const kept = described.mediaType.startsWith('image/') ? described.mediaType : (heard ?? documentMediaTypeOf(bytes, described.mediaType));
    const stored = context.blobs.put(bytes, kept, undefined, described.name);
    if (described.details !== undefined) {
      const said = cleanDetails(described.details);
      const here = context.blobs.detailsOf(stored.blobId);
      if (here.description === null && here.tags.length === 0 && here.source === null) context.blobs.setDetails(stored.blobId, said);
    }
    relinked.set(planned.id, hex(stored.blobId));
    attachmentsWritten++;
  }

  let entriesWritten = 0;
  let entriesSkipped = 0;

  const linkBody = (docId: Uint8Array, bodyState: Uint8Array): void => {
    for (const id of attachmentIdsIn(bodyState)) {
      const bytes = blobIdBytes(id);
      if (bytes === null) continue;
      if (context.blobs.describe(bytes) === null) continue;
      context.blobs.link(docId, bytes);
    }
  };

  let notebookTitle: string | null = null;
  let home: Uint8Array | null = null;
  const placed = new Map<string, Uint8Array>();
  const importNotebook = (): Uint8Array => {
    if (home !== null) return home;
    notebookTitle = importNotebookName(context.nowMs(), source.app ?? 'wrenmi');
    const made = context.notebooks.create({ title: notebookTitle, parentId: null });
    for (const notebook of tree) {
      const parent =
        notebook.parentSourceId === null ? made : (placed.get(notebook.parentSourceId) ?? made);
      const copy = context.notebooks.create({ title: notebook.title, parentId: parent });
      placed.set(notebook.sourceId, copy);
      const icon = source.journal.notebooks.find((n) => n.id === notebook.sourceId)?.icon;
      if (icon !== undefined) context.icons?.setNotebookIcon(copy, icon);
    }
    home = made;
    return made;
  };

  const arrived = context.nowMs();
  const arrivedInTrash = (deletedAt: number | null): number | null => (deletedAt === null ? null : arrived);

  const placeOf = (sourceNotebook: string | null): Uint8Array => {
    const top = importNotebook();
    return (sourceNotebook === null ? undefined : placed.get(sourceNotebook)) ?? top;
  };

  const relinkNotebooks = (body: Uint8Array): Uint8Array => {
    if (placed.size === 0) return body;
    return repointLinks(body, 'notebook', new Map([...placed].map(([from, to]) => [from, hex(to)]))) ?? body;
  };

  let entriesReplaced = 0;
  let entriesCopied = 0;
  const ran: ImportRunEntry[] = [];

  const pinFields = [...fieldTargets].filter(([, t]) => t.pins === true).map(([id]) => id);
  const sourcePinned = (body: Uint8Array): boolean => {
    if (pinFields.length === 0) return false;
    const values = fieldValuesOf(body);
    return pinFields.some((id) => values[id] === true);
  };
  const pinnedBySource: Uint8Array[] = [];
  const writtenAs = new Map<string, Uint8Array>();

  for (const entry of source.journal.entries) {
    const existing = context.entries.get(entry.docId);
    if (existing === null && !chosenEntry(entry)) continue;
    const resolution = existing === null ? 'keep' : resolutionOf(entry);

    if (existing !== null && resolution === 'replace') {
      const body = withFields(repoint(entry.bodyState, relinked) ?? entry.bodyState);
      const kept = new Set(context.entries.versions(entry.docId).map((v) => hex(v.versionId)));
      context.entries.update(entry.docId, { title: entry.title, bodyState: body, tags: tagsOf(entry.tags) }, { keepVersion: 'import' });
      context.entries.setDates(entry.docId, { createdAt: entry.createdAt, updatedAt: entry.updatedAt });
      linkBody(entry.docId, body);
      const version = context.entries.versions(entry.docId).find((v) => v.reason === 'import' && !kept.has(hex(v.versionId)));
      ran.push({
        docId: entry.docId,
        action: 'replaced',
        versionId: version?.versionId ?? null,
        priorDates: { createdAt: existing.createdAt, updatedAt: existing.updatedAt },
      });
      entriesReplaced++;
      continue;
    }

    if (existing !== null && resolution === 'copy') {
      const docId = randomFillSync(new Uint8Array(16));
      const notebookId = placeOf(entry.notebookId);
      const body = withFields(relinkNotebooks(repoint(entry.bodyState, relinked) ?? entry.bodyState));
      context.entries.importEntry({
        docId,
        title: entry.title,
        bodyState: body,
        tags: tagsOf(entry.tags),
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
        deletedAt: arrivedInTrash(entry.deletedAt),
        notebookId,
      });
      linkBody(docId, body);
      ran.push({ docId, action: 'created', versionId: null, priorDates: null });
      if (sourcePinned(entry.bodyState)) pinnedBySource.push(docId);
      writtenAs.set(hex(entry.docId), docId);
      entriesCopied++;
      continue;
    }

    if (existing !== null) {
      entriesSkipped++;
      const repaired = repoint(existing.bodyState, relinked);
      if (repaired !== null) context.entries.update(entry.docId, { bodyState: repaired });
      linkBody(entry.docId, repaired ?? existing.bodyState);
      continue;
    }
    const notebookId = placeOf(entry.notebookId);
    const body = withFields(relinkNotebooks(repoint(entry.bodyState, relinked) ?? entry.bodyState));
    context.entries.importEntry({
      docId: entry.docId,
      title: entry.title,
      bodyState: body,
      tags: tagsOf(entry.tags),
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      deletedAt: arrivedInTrash(entry.deletedAt),
      notebookId,
    });
    linkBody(entry.docId, body);
    ran.push({ docId: entry.docId, action: 'created', versionId: null, priorDates: null });
    if (sourcePinned(entry.bodyState)) pinnedBySource.push(entry.docId);
    writtenAs.set(hex(entry.docId), entry.docId);
    entriesWritten++;
  }

  if (tree.length > 0) importNotebook();

  for (const fieldId of fieldsMade) {
    const target = [...fieldTargets.values()].find((t) => t.make !== null && hex(t.make.fieldId) === hex(fieldId));
    const scope = target?.make?.scope;
    if (scope?.kind !== 'notebooks') continue;
    const notebookIds = scope.notebookIds.map((id) => placed.get(id)).filter((id): id is Uint8Array => id !== undefined).map(hex);
    if (notebookIds.length > 0) context.fields!.update(fieldId, { scope: { kind: 'notebooks', notebookIds } });
  }

  if (context.pins !== undefined) {
    const here = (id: string): Uint8Array | undefined => writtenAs.get(id) ?? placed.get(id);
    for (const item of source.journal.pins ?? []) {
      if (item.kind === 'pin') {
        const id = here(item.id);
        if (id !== undefined && context.pins.pinMany([id]) > 0 && item.colour !== undefined) {
          context.pins.setColour({ kind: 'pin', docId: hex(id) }, item.colour);
        }
        continue;
      }
      const ids = item.ids.map(here).filter((id): id is Uint8Array => id !== undefined);
      if (ids.length === 0) continue;
      const groupId = context.pins.groupNamed(item.name);
      context.pins.pinMany(ids, groupId);
      const group = context.pins.list().find((g) => g.type === 'group' && g.groupId === groupId);
      if (groupId !== null && item.colour !== undefined && group?.colour === null) {
        context.pins.setColour({ kind: 'group', groupId }, item.colour);
      }
      if (groupId !== null && item.icon !== undefined && group?.type === 'group' && group.icon === null) {
        context.pins.setGroupIcon(groupId, item.icon);
      }
    }
    context.pins.pinMany(pinnedBySource);
  }

  const closing = context.capacity();
  const fillAfter = closing.regionBytes === 0 ? 0 : closing.usedBytes / closing.regionBytes;
  const runId =
    context.runs?.record({
      source: source.app ?? 'wrenmi',
      notebookId: home,
      notebooks: home === null ? [] : [home, ...placed.values()],
      entries: ran,
      fields: fieldsMade,
    }) ?? null;
  return {
    runId: runId === null ? null : hex(runId),
    entriesWritten,
    entriesReplaced,
    entriesCopied,
    notebookTitle,
    notebooksCreated: placed.size,
    fieldsCreated: fieldsMade.length,
    entriesSkipped,
    attachmentsWritten,
    attachmentsMissing: missing,
    attachmentsWithoutRoom: withoutRoom,
    fillAfter,
    losesRotation: crossesRotation(opening, fillAfter),
  };
}

function ceilingBytes(capacity: VaultCapacity): number {
  return Math.floor(capacity.regionBytes * IMPORT_FILL_CEILING);
}

function crossesRotation(before: VaultCapacity, fillAfter: number): boolean {
  const fillBefore = before.regionBytes === 0 ? 0 : before.usedBytes / before.regionBytes;
  return fillBefore <= ROTATION_CEILING && fillAfter > ROTATION_CEILING;
}

function repoint(bodyState: Uint8Array, relinked: ReadonlyMap<string, string>): Uint8Array | null {
  const present = attachmentIdsIn(bodyState);
  const changes = present.filter((id) => relinked.has(id));
  if (changes.length === 0) return null;

  let doc = documentFrom(bodyState);
  for (const from of changes) {
    const to = relinked.get(from);
    if (to === undefined) continue;
    doc = documentFrom(repointAttachment(encodeState(doc), from, to));
  }
  return encodeState(doc);
}

export interface UndoReport {
  readonly deleted: number;
  readonly restored: number;
  readonly untouched: number;
  readonly done: boolean;
}

export function undoImport(
  runId: Uint8Array,
  context: Pick<ImportContext, 'entries' | 'notebooks' | 'blobs' | 'fields'> & { readonly runs: ImportRunLog },
  options: { readonly limit?: number | undefined } = {},
): UndoReport | null {
  const run = context.runs.list().find((r) => hex(r.runId) === hex(runId));
  if (run === undefined || run.undoneAt !== null) return null;
  const forget = (docId: Uint8Array): boolean => destroyEntry(context, docId);
  let deleted = 0;
  let restored = 0;
  let untouched = 0;
  const all = context.runs.entriesOf(runId);
  const from = context.runs.undoneThrough(runId);
  const batch = all.slice(from, options.limit === undefined ? undefined : from + options.limit);
  for (const entry of batch) {
    context.runs.advance(runId, 1);
    if (entry.action === 'created') {
      if (forget(entry.docId)) deleted++;
      else untouched++;
      continue;
    }
    const here = context.entries.get(entry.docId);
    if (here === null || here.deletedAt !== null) {
      untouched++;
      continue;
    }
    if (entry.versionId === null || !context.entries.restoreVersion(entry.docId, entry.versionId)) {
      untouched++;
      continue;
    }
    if (entry.priorDates !== null) context.entries.setDates(entry.docId, entry.priorDates);
    restored++;
  }
  if (from + batch.length < all.length) return { deleted, restored, untouched, done: false };

  const live = (): Set<string> => new Set(context.notebooks.list().map((n) => hex(n.docId)));
  const parents = (): Map<string, string | null> =>
    new Map(context.notebooks.list().map((n) => [hex(n.docId), n.parentId === null ? null : hex(n.parentId)]));
  for (const notebookId of context.runs.notebooksOf(runId).reverse()) {
    if (!live().has(hex(notebookId))) continue;
    const holdsNotebook = [...parents().values()].includes(hex(notebookId));
    if (holdsNotebook || context.notebooks.contentsOf(notebookId).totalEntries > 0) continue;
    context.notebooks.remove(notebookId);
    for (const swept of context.notebooks.purge(notebookId) ?? []) forget(swept);
  }
  for (const fieldId of context.runs.fieldsOf(runId)) {
    const fields = context.fields;
    if (fields === undefined || fields.get(fieldId) === null) continue;
    if (context.entries.fieldUsage(hex(fieldId)) === 0) fields.remove(fieldId);
  }
  context.runs.markUndone(runId);
  return { deleted, restored, untouched, done: true };
}
