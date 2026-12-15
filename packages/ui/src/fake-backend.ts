import type {
  FieldDefinition,
  KeptBy,
  PinItem,
  FieldValue,
  FieldValuesPatch,
  AttachmentMetadataPolicy,
  CreationOptionsResponse,
  AttachmentResponse,
  AutoLock,
  CreateAttachmentResponse,
  ImageOptimisation,
  WebPictures,
  SecurityGuidance,
  SettingsResponse,
  TrashSettings,
  DocumentExportSettings,
  BackupSettings,
  RecentBackup,
  EmptyTrashResponse,
  CreationProgressResponse,
  EntryDetail,
  EntrySummary,
  DeleteAttachmentsResponse,
  DestroyVaultResponse,
  ReplaceAttachmentResponse,
  AttachmentAbout,
  RenameAttachmentResponse,
  ScrubAttachmentsResponse,
  ImageMetadataDetail,
  ChangeImageMetadataResponse,
  StoredAs,
  StoredAttachment,
  StoredAttachmentsResponse,
  AttachmentEntriesResponse,
  VaultUsageResponse,
  View,
  Writing,
} from '@wrenmi/api-contract';

import {
  phraseFor,
  ENTRY_META_FIELD,
  ICON,
  ICON_KEY,
  DEFAULT_AUTO_LOCK,
  DEFAULT_IMAGE_OPTIMISATION,
  DEFAULT_WEB_PICTURES,
  DEFAULT_SECURITY_GUIDANCE,
  DEFAULT_TRASH_SETTINGS,
  DEFAULT_DOCUMENT_EXPORT,
  DEFAULT_BACKUP_SETTINGS,
  DEFAULT_VIEW,
  DEFAULT_WRITING,
  MAX_NOTEBOOK_DEPTH,
  MAX_PINS,
  MAX_PIN_GROUPS,
  resolveShortcuts,
  shortcutProblem,
  MATCH_CLOSE,
  MATCH_OPEN,
} from '@wrenmi/api-contract';

import * as Y from 'yjs';

import { excerptOf, thumbnailOf } from './entry-thumbnail.js';
import { base64Of, bytesOf } from './base64.js';
import { fieldValuesIn, setValueInDoc } from './fields.js';
import type { Transport, TransportReply } from './transport.js';

type FakePinItem =
  | { kind: 'pin'; id: string; colour?: string }
  | { kind: 'group'; groupId: string; name: string; open: boolean; colour?: string; icon?: string; ids: string[] };

interface Row {
  docId: string;
  title: string;
  bodyState: string;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  notebookId: string | null;
  trashedWith: string | null;
  deletedAt: number | null;
  purgedAt: number | null;
}

export interface FakeBackend extends Transport {
  readonly calls: { method: string; path: string }[];
  countOf(method: string, pathIncludes: string): number;
  bodyOf(method: string, pathIncludes: string): unknown;
  seed(row: Partial<Row> & { docId: string }): void;
  setUsage(patch: Partial<VaultUsageResponse>): void;
  failNext(method: string, path: string, code?: string, status?: number): void;
  row(docId: string): Row | undefined;
  reportProgress(progress: Partial<CreationProgressResponse>): void;
  finishCreation(): void;
  finishUnlock(): void;
}

let counter = 0;

const OPENING_NOTEBOOK_NAME = 'Journal';

const UNCATEGORISED_NOTEBOOK_NAME = 'Uncategorised';

interface FakeVersion {
  readonly versionId: string;
  readonly takenAt: number;
  readonly reason: 'session' | 'restore' | 'import' | 'markdown';
  readonly title: string;
  readonly bodyState: string;
  readonly byteLength: number;
}

function fakeCompared(was: { title: string; bodyState: string }, now: { title: string; bodyState: string }) {
  const lines = (side: { title: string; bodyState: string }): string[] => {
    const body = plainMarkdown(side.bodyState).replace(/\n$/, '');
    return [side.title === '' ? 'Untitled' : side.title, '', ...(body === '' ? [] : body.split('\n'))];
  };
  const before = lines(was);
  const after = lines(now);
  const marked = (mine: string[], theirs: string[]) => mine.map((text) => (text === '' ? [] : [{ text, changed: !theirs.includes(text) }]));
  const pairs: [number, number][] = [];
  let from = 0;
  before.forEach((text, i) => {
    const at = after.indexOf(text, from);
    if (text !== '' && at >= 0) {
      pairs.push([i, at]);
      from = at + 1;
    }
  });
  return { was: marked(before, after), now: marked(after, before), pairs };
}

function plainMarkdown(bodyState: string): string {
  if (bodyState === '') return '';
  try {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Uint8Array.from(atob(bodyState), (c) => c.charCodeAt(0)));
    const paragraphs = doc
      .getXmlFragment('body')
      .toArray()
      .map((node) => (node instanceof Y.XmlElement ? node.toArray().map((t) => (t instanceof Y.XmlText ? t.toString() : '')).join('') : ''));
    const text = paragraphs.join('\n\n');
    return text === '' ? '' : `${text}\n`;
  } catch {
    return '';
  }
}

function plainBody(markdown: string): string {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment('body');
  const text = markdown.replace(/\n+$/, '');
  for (const words of text === '' ? [] : text.split(/\n{2,}/)) {
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText(words)]);
    fragment.push([paragraph]);
  }
  return btoa(String.fromCharCode(...Y.encodeStateAsUpdate(doc)));
}

const nextId = (): string => (++counter).toString(16).padStart(32, '0');

const fromBase64 = (text: string): Uint8Array => {
  try {
    return bytesOf(text);
  } catch {
    return new Uint8Array(0);
  }
};

function withValues(bodyState: string, values: Readonly<Record<string, FieldValue | null>>): string {
  const doc = new Y.Doc();
  const bytes = fromBase64(bodyState);
  try {
    if (bytes.length > 0) Y.applyUpdate(doc, bytes);
  } catch { /* ignored */ }
  for (const [fieldId, value] of Object.entries(values)) setValueInDoc(doc, fieldId, value);
  return base64Of(Y.encodeStateAsUpdate(doc));
}

function sectionsOfBody(
  bodyState: string,
  stamp: boolean,
): { sections: { anchor: string | null; level: number; text: string }[]; bodyState: string } {
  if (bodyState === '') return { sections: [], bodyState };
  const doc = new Y.Doc();
  Y.applyUpdate(doc, fromBase64(bodyState));
  const headings: Y.XmlElement[] = [];
  const walk = (node: Y.XmlFragment | Y.XmlElement): void => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === 'heading') headings.push(child);
      else walk(child);
    }
  };
  walk(doc.getXmlFragment('body'));
  const anchorOf = (h: Y.XmlElement): string | null => {
    const a = h.getAttribute('anchor') as unknown;
    return typeof a === 'string' && /^[0-9a-f]{12}$/.test(a) ? a : null;
  };
  let changed = false;
  if (stamp) {
    const seen = new Set<string>();
    for (const h of headings) {
      const a = anchorOf(h);
      if (a !== null && !seen.has(a)) {
        seen.add(a);
        continue;
      }
      const fresh = Array.from(crypto.getRandomValues(new Uint8Array(6)), (x) => x.toString(16).padStart(2, '0')).join('');
      seen.add(fresh);
      h.setAttribute('anchor', fresh);
      changed = true;
    }
  }
  const sections = headings.map((h) => ({
    anchor: anchorOf(h),
    level: Number(h.getAttribute('level') as unknown) || 1,
    text: h
      .toArray()
      .filter((c): c is Y.XmlText => c instanceof Y.XmlText)
      .map((t) => (t.toDelta() as { insert?: unknown }[]).map((op) => (typeof op.insert === 'string' ? op.insert : '')).join(''))
      .join('')
      .replace(/\s+/g, ' ')
      .trim(),
  }));
  return { sections, bodyState: changed ? base64Of(Y.encodeStateAsUpdate(doc)) : bodyState };
}

function picturesOf(bodyState: string): string[] {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, fromBase64(bodyState));
  } catch {
    return [];
  }
  const found: string[] = [];
  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText | Y.XmlHook): void => {
    if (node instanceof Y.XmlElement) {
      const id = node.getAttribute('blobId');
      if (typeof id === 'string') found.push(id);
    }
    if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) for (const child of node.toArray()) walk(child);
  };
  walk(doc.getXmlFragment('body'));
  return found;
}

function previewOf(bodyState: string): { excerpt: string; thumbnail: string | null; icon: string | null } {
  try {
    const doc = new Y.Doc();
    const bytes = Uint8Array.from(atob(bodyState), (c) => c.charCodeAt(0));
    if (bytes.length > 0) Y.applyUpdate(doc, bytes);
    const icon = doc.getMap(ENTRY_META_FIELD).get(ICON_KEY);
    return { excerpt: excerptOf(doc), thumbnail: thumbnailOf(doc), icon: typeof icon === 'string' && ICON.test(icon) ? icon : null };
  } catch {
    return { excerpt: '', thumbnail: null, icon: null };
  }
}

const summary = (row: Row): EntrySummary => ({
  docId: row.docId,
  title: row.title,
  ...previewOf(row.bodyState),
  tags: row.tags,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  notebookId: row.notebookId,
});

function withTodo<T extends EntrySummary | EntryDetail>(entry: T, row: Row, defs: readonly FieldDefinition[]): T {
  const of = (role: 'todo' | 'done' | 'due') => defs.find((f) => f.role === role)?.fieldId;
  const values = fieldValuesIn(Uint8Array.from(atob(row.bodyState), (c) => c.charCodeAt(0))) as Record<string, unknown>;
  const todo = of('todo');
  if (todo === undefined || values[todo] !== true) return { ...entry, todo: null };
  const done = of('done');
  const dueId = of('due');
  const due = dueId === undefined ? undefined : values[dueId];
  return { ...entry, todo: { done: done !== undefined && values[done] === true, due: typeof due === 'string' ? due : null } };
}

const refusedNotebook = (reason: string) => ({
  status: 409,
  body: { error: { code: 'NOTEBOOK_REFUSED', message: reason } },
});

const detail = (row: Row): EntryDetail => ({
  docId: row.docId,
  title: row.title,
  body: '',
  bodyState: row.bodyState,
  ...previewOf(row.bodyState),
  tags: row.tags,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  deletedAt: row.deletedAt,
  notebookId: row.notebookId,
});

const ok = (body: unknown): TransportReply => ({ status: 200, body });
const notFound = (): TransportReply => ({
  status: 404,
  body: { error: { code: 'NOT_FOUND', message: 'no such entry' } },
});

const CREATION_OPTIONS = {
  presets: [
    {
      id: 'text-only',
      displayName: 'Simple',
      detail: 'Mostly writing',
      containerBytes: 104_857_600,
      perVaultBytes: 24_444_928,
      textEntries: 5_925,
      photographsOriginal: 5,
      photographsDownscaled: 59,
    },
    {
      id: 'everyday',
      displayName: 'Everyday',
      detail: 'Writing, photos and documents',
      containerBytes: 524_288_000,
      perVaultBytes: 122_314_752,
      textEntries: 29_819,
      photographsOriginal: 26,
      photographsDownscaled: 298,
    },
    {
      id: 'archive',
      displayName: 'Archive',
      detail: 'Lots of photos and files',
      containerBytes: 4_294_967_296,
      perVaultBytes: 1_002_139_648,
      textEntries: 244_620,
      photographsOriginal: 219,
      photographsDownscaled: 2_446,
    },
  ],
  defaultPresetId: 'everyday',
  customSizes: [
    {
      containerBytes: 104_857_600,
      perVaultBytes: 24_444_928,
      textEntries: 5_925,
      photographsOriginal: 5,
      photographsDownscaled: 59,
    },
    {
      containerBytes: 157_286_400,
      perVaultBytes: 36_679_680,
      textEntries: 8_912,
      photographsOriginal: 8,
      photographsDownscaled: 89,
    },
    {
      containerBytes: 209_715_200,
      perVaultBytes: 48_914_432,
      textEntries: 11_899,
      photographsOriginal: 10,
      photographsDownscaled: 118,
    },
    {
      containerBytes: 262_144_000,
      perVaultBytes: 61_145_088,
      textEntries: 14_885,
      photographsOriginal: 13,
      photographsDownscaled: 148,
    },
    {
      containerBytes: 314_572_800,
      perVaultBytes: 73_379_840,
      textEntries: 17_872,
      photographsOriginal: 16,
      photographsDownscaled: 178,
    },
    {
      containerBytes: 419_430_400,
      perVaultBytes: 97_845_248,
      textEntries: 23_845,
      photographsOriginal: 21,
      photographsDownscaled: 238,
    },
    {
      containerBytes: 524_288_000,
      perVaultBytes: 122_314_752,
      textEntries: 29_819,
      photographsOriginal: 26,
      photographsDownscaled: 298,
    },
    {
      containerBytes: 629_145_600,
      perVaultBytes: 146_780_160,
      textEntries: 35_792,
      photographsOriginal: 32,
      photographsDownscaled: 357,
    },
    {
      containerBytes: 786_432_000,
      perVaultBytes: 183_480_320,
      textEntries: 44_752,
      photographsOriginal: 40,
      photographsDownscaled: 447,
    },
    {
      containerBytes: 1_073_741_824,
      perVaultBytes: 250_519_552,
      textEntries: 61_119,
      photographsOriginal: 54,
      photographsDownscaled: 611,
    },
    {
      containerBytes: 1_342_177_280,
      perVaultBytes: 313_155_584,
      textEntries: 76_411,
      photographsOriginal: 68,
      photographsDownscaled: 764,
    },
    {
      containerBytes: 1_610_612_736,
      perVaultBytes: 375_787_520,
      textEntries: 91_702,
      photographsOriginal: 82,
      photographsDownscaled: 917,
    },
    {
      containerBytes: 2_147_483_648,
      perVaultBytes: 501_059_584,
      textEntries: 122_286,
      photographsOriginal: 109,
      photographsDownscaled: 1_222,
    },
    {
      containerBytes: 2_684_354_560,
      perVaultBytes: 626_327_552,
      textEntries: 152_869,
      photographsOriginal: 137,
      photographsDownscaled: 1_528,
    },
    {
      containerBytes: 3_221_225_472,
      perVaultBytes: 751_595_520,
      textEntries: 183_452,
      photographsOriginal: 164,
      photographsDownscaled: 1_834,
    },
    {
      containerBytes: 4_294_967_296,
      perVaultBytes: 1_002_139_648,
      textEntries: 244_620,
      photographsOriginal: 219,
      photographsDownscaled: 2_446,
    },
    {
      containerBytes: 5_368_709_120,
      perVaultBytes: 1_252_679_680,
      textEntries: 305_787,
      photographsOriginal: 274,
      photographsDownscaled: 3_057,
    },
    {
      containerBytes: 6_442_450_944,
      perVaultBytes: 1_503_215_616,
      textEntries: 366_953,
      photographsOriginal: 329,
      photographsDownscaled: 3_669,
    },
    {
      containerBytes: 8_589_934_592,
      perVaultBytes: 2_004_295_680,
      textEntries: 489_287,
      photographsOriginal: 439,
      photographsDownscaled: 4_892,
    },
  ],
  maxVaults: 3,
  suggestedNames: ['backup', 'scratch', 'disk2'],
} satisfies CreationOptionsResponse;

function createdSize(request: { presetId?: string; containerBytes?: number } | undefined): {
  perVaultBytes: number;
  containerBytes: number;
  textEntries: number;
} {
  const size =
    CREATION_OPTIONS.customSizes.find((stop) => stop.containerBytes === request?.containerBytes) ??
    CREATION_OPTIONS.presets.find((preset) => preset.id === (request?.presetId ?? 'everyday')) ??
    CREATION_OPTIONS.presets[1]!;
  return { perVaultBytes: size.perVaultBytes, containerBytes: size.containerBytes, textEntries: size.textEntries };
}

const DEFAULT_USAGE: VaultUsageResponse = {
  usedBytes: 14_675_968,
  regionBytes: 122_314_752,
  headroomBytes: 107_563_008,
  headroomTextEntries: 26_260,
  fraction: 0.12,
  warn: false,
  full: false,
  maxAttachmentBytes: 34_394_112,
  reclaimableBytes: 0,
  current: {
    containerBytes: 524_288_000,
    perVaultBytes: 122_314_752,
    textEntries: 29_819,
    photographsDownscaled: 298,
    savesRoom: true,
    picturesFollowSize: true,
  },
  nextSize: { nominalBytes: 786_432_000, perVaultBytes: 183_480_320, textEntries: 44_752 },
  sizeOptions: [
    {
      nominalBytes: 786_432_000,
      perVaultBytes: 183_480_320,
      textEntries: 44_752,
      photographsOriginal: 40,
      photographsDownscaled: 447,
    },
    {
      nominalBytes: 1_073_741_824,
      perVaultBytes: 250_519_552,
      textEntries: 61_119,
      photographsOriginal: 54,
      photographsDownscaled: 611,
    },
    {
      nominalBytes: 1_610_612_736,
      perVaultBytes: 375_787_520,
      textEntries: 91_702,
      photographsOriginal: 82,
      photographsDownscaled: 917,
    },
    {
      nominalBytes: 2_147_483_648,
      perVaultBytes: 501_059_584,
      textEntries: 122_286,
      photographsOriginal: 109,
      photographsDownscaled: 1_222,
    },
    {
      nominalBytes: 3_221_225_472,
      perVaultBytes: 751_595_520,
      textEntries: 183_452,
      photographsOriginal: 164,
      photographsDownscaled: 1_834,
    },
    {
      nominalBytes: 4_294_967_296,
      perVaultBytes: 1_002_139_648,
      textEntries: 244_620,
      photographsOriginal: 219,
      photographsDownscaled: 2_446,
    },
    {
      nominalBytes: 6_442_450_944,
      perVaultBytes: 1_503_215_616,
      textEntries: 366_953,
      photographsOriginal: 329,
      photographsDownscaled: 3_669,
    },
    {
      nominalBytes: 8_589_934_592,
      perVaultBytes: 2_004_295_680,
      textEntries: 489_287,
      photographsOriginal: 439,
      photographsDownscaled: 4_892,
    },
    {
      nominalBytes: 12_884_901_888,
      perVaultBytes: 3_006_455_808,
      textEntries: 733_955,
      photographsOriginal: 658,
      photographsDownscaled: 7_339,
    },
    {
      nominalBytes: 17_179_869_184,
      perVaultBytes: 4_008_615_936,
      textEntries: 978_623,
      photographsOriginal: 878,
      photographsDownscaled: 9_786,
    },
    {
      nominalBytes: 34_359_738_368,
      perVaultBytes: 8_017_252_352,
      textEntries: 1_957_294,
      photographsOriginal: 1_756,
      photographsDownscaled: 19_572,
    },
    {
      nominalBytes: 68_719_476_736,
      perVaultBytes: 16_034_525_184,
      textEntries: 3_914_636,
      photographsOriginal: 3_514,
      photographsDownscaled: 39_146,
    },
  ],
};

const SCRUBBED_HERE =
  /^(image\/(jpeg|png|webp)|application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation)|application\/vnd\.oasis\.opendocument\.(text|spreadsheet|presentation))$/;

export function fakeBackend(
  options: {
    unlocked?: boolean;
    usage?: Partial<VaultUsageResponse>;
    storage?: readonly (readonly [string, StoredAttachment])[];
    imageMetadata?: Readonly<Record<string, readonly ImageMetadataDetail[]>>;
    failResize?: boolean | 'CONTAINER_IN_USE';
    failUnlock?: boolean;
    newerJournal?: boolean;
    readOnlyJournal?: boolean;
    readOnlyVersions?: { thisVersion?: string; needsVersion?: string };
    passwordChange?: 'ok' | 'wrong' | 'error';
    securityKey?: {
      readonly pinSet?: boolean;
      readonly alwaysUv?: boolean;
      readonly canSkipPin?: boolean;
      readonly refuse?: string;
      readonly alreadyAdded?: boolean;
      readonly swappedAfterConfirm?: boolean;
    };
    securityKeys?: readonly number[];
    touchOnlyKeys?: readonly number[];
    keyNames?: Readonly<Record<number, string>>;
    keyWaiting?: boolean;
    recoveryWords?: boolean;
    unlockKeyPin?: string;
    slowRequests?: boolean;
    noNotebooks?: boolean;
    guidance?: Partial<SecurityGuidance>;
    writing?: Partial<Writing>;
    trash?: Partial<TrashSettings>;
    documentExport?: Partial<DocumentExportSettings>;
    backup?: Partial<BackupSettings>;
    backupRecent?: readonly RecentBackup[];
    verifyProblems?: readonly { kind: string; id?: string; entries?: string[]; detail: string }[];
    view?: Partial<View>;
    shortcuts?: Readonly<Record<string, string>>;
    autoLock?: Partial<AutoLock>;
    destroyRefuses?: boolean;
    rotate?: 'ok' | 'wrong' | 'no-headroom' | 'room-after-tidy' | 'error';
    holdCreation?: boolean;
    holdUnlock?: boolean;
    destination?: 'ok' | 'exists' | 'no-room' | 'unwritable' | 'not-empty' | 'no-free-space-figure' | 'too-large';
    keptBy?: KeptBy;
    resizeRefuses?: boolean;
    fields?: readonly FieldDefinition[];
  } = {},
): FakeBackend {
  const fileTagsOf = (bodyState: string): string[] => [
    ...new Set(blobIdsIn(bodyState).flatMap((id) => stored.get(id)?.details?.tags ?? [])),
  ];
  const blobIdsIn = (bodyState: string): string[] => {
    if (bodyState === '') return [];
    let decoded: string;
    try {
      decoded = atob(bodyState);
    } catch {
      return [];
    }
    return [...new Set(decoded.match(/[0-9a-f]{32}/gu) ?? [])];
  };

  const repointInState = (bodyState: string, from: string, to: string): string => {
    if (bodyState === '' || from.length !== to.length) return bodyState;
    let decoded: string;
    try {
      decoded = atob(bodyState);
    } catch {
      return bodyState;
    }
    return btoa(decoded.split(from).join(to));
  };

  const entries = new Map<string, Row>();
  const tagColours = new Map<string, string>();
  const tagIcons = new Map<string, string>();
  const notebookIcons = new Map<string, string>();
  let fieldDefs: FieldDefinition[] = [...(options.fields ?? [])];
  let pinStore: FakePinItem[] = [];
  const notebooks = new Map<
    string,
    {
      docId: string;
      title: string;
      parentId: string | null;
      createdAt: number;
      updatedAt: number;
      deletedAt: number | null;
      trashedWith: string | null;
      role: 'uncategorised' | null;
      position?: number | null;
    }
  >();
  const ensureHome = (): string => {
    const existing = [...notebooks.values()].find(
      (n) => n.parentId === null && n.deletedAt === null && n.role === null,
    );
    if (existing !== undefined) return existing.docId;
    const book = {
      docId: nextId(),
      title: OPENING_NOTEBOOK_NAME,
      parentId: null,
      createdAt: now(),
      updatedAt: now(),
      deletedAt: null,
      trashedWith: null,
      role: null,
    };
    notebooks.set(book.docId, book);
    return book.docId;
  };

  const ensureUncategorised = (): string => {
    const live = [...notebooks.values()].find(
      (n) => n.role === 'uncategorised' && n.deletedAt === null,
    );
    if (live !== undefined) return live.docId;
    const trashed = [...notebooks.values()].find(
      (n) => n.role === 'uncategorised' && n.deletedAt !== null,
    );
    if (trashed !== undefined) {
      trashed.deletedAt = null;
      trashed.trashedWith = null;
      if (trashed.parentId !== null && notebooks.get(trashed.parentId)?.deletedAt !== null) {
        trashed.parentId = null;
      }
      trashed.updatedAt = now();
      return trashed.docId;
    }
    const book = {
      docId: nextId(),
      title: UNCATEGORISED_NOTEBOOK_NAME,
      parentId: null,
      createdAt: now(),
      updatedAt: now(),
      deletedAt: null,
      trashedWith: null,
      role: 'uncategorised' as const,
    };
    notebooks.set(book.docId, book);
    return book.docId;
  };
  const blobs = new Map<string, { mediaType: string; data: string }>();
  const stored = new Map<string, StoredAttachment>(options.storage ?? []);
  const imageMetadata = new Map<string, readonly ImageMetadataDetail[]>(Object.entries(options.imageMetadata ?? {}));
  for (const [id, item] of stored) {
    if (blobs.has(id)) continue;
    blobs.set(id, {
      mediaType: item.mediaType,
      data: 'x'.repeat(Math.floor(Math.min(item.byteLength, 65_536) / 4) * 4),
    });
  }
  let metadataPolicy: AttachmentMetadataPolicy = 'keep';
  let imageOptimisation: ImageOptimisation = DEFAULT_IMAGE_OPTIMISATION;
  let webPictures: WebPictures = DEFAULT_WEB_PICTURES;
  let guidance: SecurityGuidance = { ...DEFAULT_SECURITY_GUIDANCE, recoveryWordsOffered: true, ...options.guidance };
  let autoLock: AutoLock = { ...DEFAULT_AUTO_LOCK, ...options.autoLock };
  let writing: Writing = { ...DEFAULT_WRITING, spellcheck: false, ...options.writing };
  let spellingWords: string[] = [];
  let view: View = { ...DEFAULT_VIEW, ...options.view };
  let trashSettings: TrashSettings = { ...DEFAULT_TRASH_SETTINGS, ...options.trash };
  let documentExport: DocumentExportSettings = { ...DEFAULT_DOCUMENT_EXPORT, ...options.documentExport };
  let backupSettings: BackupSettings = { ...DEFAULT_BACKUP_SETTINGS, ...options.backup };
  const backupRecent: RecentBackup[] =
    options.backupRecent === undefined
      ? backupSettings.lastAt === null
        ? []
        : [{ at: backupSettings.lastAt, fingerprint: null }]
      : [...options.backupRecent];
  const backupState = () => {
    const created = [...entries.values()].filter((e) => e.deletedAt === null).map((e) => e.createdAt);
    return { ...backupSettings, since: backupSettings.lastAt ?? (created.length === 0 ? null : Math.min(...created)), recent: backupRecent };
  };
  let shortcuts: Record<string, string> = { ...options.shortcuts };
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let unlocked = options.unlocked ?? true;
  let tidiedForRotation = false;
  const securityKeys = [...(options.securityKeys ?? [])];
  let confirmedForNewKey = false;
  let swapped = false;
  let touchOnlyKeys: boolean[] = securityKeys.map((_, i) => options.touchOnlyKeys?.includes(i) === true);
  const keyNames = new Map<number, string>(Object.entries(options.keyNames ?? {}).map(([i, name]) => [securityKeys[Number(i)] ?? -1, name]));
  const keyList = () =>
    securityKeys.map((addedAt, id) => ({ id, addedAt, touchOnly: touchOnlyKeys[id] === true, ...(keyNames.has(addedAt) ? { name: keyNames.get(addedAt)! } : {}) }));
  let planned = new Set<number>();
  let plannedWords = new Set<number>();
  const presentKey = () =>
    options.securityKey === undefined
      ? null
      : {
          product: 'Security key',
          pinSet: options.securityKey.pinSet === true,
          alwaysUv: options.securityKey.alwaysUv === true,
          canSkipPin: options.securityKey.canSkipPin === true,
          model: '',
        };
  let recoveryMade = options.recoveryWords === true;
  let recoveryDraft = false;
  let usage: VaultUsageResponse = { ...DEFAULT_USAGE, ...options.usage };
  let progress: CreationProgressResponse = {
    running: false,
    phase: 'writing',
    fraction: 0,
    vaultsSealed: 0,
    vaultCount: 0,
  };
  let releaseCreation: (() => void) | undefined;
  let releaseUnlock: (() => void) | undefined;
  const failOnce = new Map<string, { readonly code: string; readonly status: number }>();
  let clock = 1_700_000_000_000;
  const versions = new Map<string, FakeVersion[]>();

  const now = (): number => ++clock;

  if (options.noNotebooks !== true) ensureHome();

  function keepVersion(row: Row, reason: FakeVersion['reason']): void {
    const kept = versions.get(row.docId) ?? [];
    kept.unshift({
      versionId: nextId(),
      takenAt: now(),
      reason,
      title: row.title,
      bodyState: row.bodyState,
      byteLength: row.title.length + Math.floor((row.bodyState.length * 3) / 4),
    });
    versions.set(row.docId, kept.slice(0, 20));
  }

  const route = (method: string, path: string, body?: unknown): TransportReply => {
    const [route_, query = ''] = path.split('?');
    const params = new URLSearchParams(query);
    if (
      options.readOnlyJournal === true &&
      unlocked &&
      method !== 'GET' &&
      !/^\/(vault\/(unlock|lock|verify|verify-password|export|export\/lock-passphrase|destination-check|name-advice)|markdown\/document)$/.test(route_ ?? '')
    ) {
      return { status: 409, body: { error: { code: 'READ_ONLY', message: 'this journal is open read-only' } } };
    }
    const patch = body as
      | Partial<{ title: string; tags: string[]; bodyState: string; startsSession: boolean; fields: FieldValuesPatch }>
      | undefined;

    const fieldRefused = (reason: string): TransportReply => ({
      status: 409,
      body: { error: { code: 'FIELD_REFUSED', message: reason } },
    });
    const nameTaken = (name: string, except: string | null): boolean =>
      fieldDefs.some((f) => f.fieldId !== except && f.name.trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase());
    const usageOf = (fieldId: string): number =>
      [...entries.values()].filter((row) => row.purgedAt === null && fieldId in fieldValuesIn(fromBase64(row.bodyState))).length;
    const pinRefused = (reason: string): TransportReply => ({ status: 409, body: { error: { code: 'PIN_REFUSED', message: reason } } });
    const livePin = (id: string): { docId: string; kind: 'entry' | 'notebook'; title: string } | null => {
      const row = entries.get(id);
      if (row !== undefined) {
        return row.deletedAt === null && row.purgedAt === null ? { docId: id, kind: 'entry', title: row.title } : null;
      }
      const book = notebooks.get(id);
      return book !== undefined && book.deletedAt === null ? { docId: id, kind: 'notebook', title: book.title } : null;
    };
    const allPinned = (): string[] => pinStore.flatMap((item) => (item.kind === 'pin' ? [item.id] : item.ids));
    const dropPins = (gone: (id: string) => boolean): void => {
      pinStore = pinStore
        .filter((item) => item.kind !== 'pin' || !gone(item.id))
        .map((item) => (item.kind === 'group' ? { ...item, ids: item.ids.filter((id) => !gone(id)) } : item));
    };
    const listPins = (): TransportReply => {
      dropPins((id) => (entries.get(id)?.purgedAt ?? null) !== null || (!entries.has(id) && !notebooks.has(id)));
      return ok({
        items: pinStore.flatMap((item): PinItem[] => {
          if (item.kind === 'group') {
            const pins = item.ids.map(livePin).filter((pin) => pin !== null);
            const colour = (item.colour ?? null) as PinItem['colour'];
            return [{ type: 'group' as const, groupId: item.groupId, name: item.name, open: item.open, colour, icon: item.icon ?? null, pins }];
          }
          const pin = livePin(item.id);
          return pin === null ? [] : [{ type: 'pin' as const, ...pin, colour: (item.colour ?? null) as PinItem['colour'] }];
        }),
      });
    };
    const groupAt = (groupId: string) => pinStore.findIndex((item) => item.kind === 'group' && item.groupId === groupId);
    const nameTakenPin = (name: string, except: string | null) =>
      pinStore.some((item) => item.kind === 'group' && item.groupId !== except && item.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase());
    if (route_ === '/pins' && method === 'GET') return listPins();
    if (route_ === '/pins/groups' && method === 'POST') {
      const { name } = body as { name: string };
      if (nameTakenPin(name, null)) return pinRefused('name-taken');
      if (pinStore.filter((item) => item.kind === 'group').length >= MAX_PIN_GROUPS) return pinRefused('too-many-groups');
      pinStore.push({ kind: 'group', groupId: nextId(), name: name.trim(), open: true, ids: [] });
      return listPins();
    }
    if (route_?.startsWith('/pins/groups/') === true) {
      const groupId = route_.slice('/pins/groups/'.length);
      const at = groupAt(groupId);
      if (at < 0) return pinRefused('no-such-group');
      const group = pinStore[at] as Extract<FakePinItem, { kind: 'group' }>;
      if (method === 'PATCH') {
        const patch = body as { name?: string; open?: boolean };
        if (patch.name !== undefined && nameTakenPin(patch.name, groupId)) return pinRefused('name-taken');
        pinStore[at] = { ...group, ...(patch.name === undefined ? {} : { name: patch.name.trim() }), ...(patch.open === undefined ? {} : { open: patch.open }) };
        return listPins();
      }
      if (method === 'DELETE') {
        pinStore.splice(at, 1, ...group.ids.map((id) => ({ kind: 'pin' as const, id })));
        return listPins();
      }
    }
    if (route_ === '/pins/move' && method === 'POST') {
      const move = body as { subject: { kind: 'pin'; docId: string } | { kind: 'group'; groupId: string }; groupId: string | null; before: string | null };
      if (move.subject.kind === 'group' && move.groupId !== null) return pinRefused('bad-move');
      let moving: FakePinItem;
      if (move.subject.kind === 'group') {
        const at = groupAt(move.subject.groupId);
        if (at < 0) return pinRefused('no-such-group');
        moving = pinStore.splice(at, 1)[0]!;
      } else {
        const id = move.subject.docId;
        if (!allPinned().includes(id)) return pinRefused('no-such-item');
        const loose = pinStore.find((item) => item.kind === 'pin' && item.id === id);
        dropPins((p) => p === id);
        moving = loose !== undefined && move.groupId === null ? loose : { kind: 'pin', id };
      }
      if (move.groupId === null) {
        const at = move.before === null ? pinStore.length : pinStore.findIndex((item) => (item.kind === 'pin' ? item.id : item.groupId) === move.before);
        pinStore.splice(at < 0 ? pinStore.length : at, 0, moving);
      } else {
        const g = groupAt(move.groupId);
        if (g < 0 || moving.kind !== 'pin') return pinRefused('bad-move');
        const group = pinStore[g] as Extract<FakePinItem, { kind: 'group' }>;
        const ids = [...group.ids];
        const at = move.before === null ? ids.length : ids.indexOf(move.before);
        ids.splice(at < 0 ? ids.length : at, 0, moving.id);
        pinStore[g] = { ...group, ids };
      }
      return listPins();
    }
    if (route_ === '/pins/icon' && method === 'POST') {
      const { groupId, icon } = body as { groupId: string; icon: string | null };
      const at = pinStore.findIndex((item) => item.kind === 'group' && item.groupId === groupId);
      if (at < 0) return pinRefused('no-such-group');
      const next = { ...(pinStore[at] as Extract<FakePinItem, { kind: 'group' }>) };
      delete next.icon;
      pinStore[at] = icon === null ? next : { ...next, icon };
      return listPins();
    }
    if (route_ === '/pins/colour' && method === 'POST') {
      const { subject, colour } = body as {
        subject: { kind: 'pin'; docId: string } | { kind: 'group'; groupId: string };
        colour: string | null;
      };
      const at = pinStore.findIndex((item) =>
        subject.kind === 'group' ? item.kind === 'group' && item.groupId === subject.groupId : item.kind === 'pin' && item.id === subject.docId,
      );
      if (at < 0) return pinRefused('no-such-item');
      const next = { ...pinStore[at]! };
      delete next.colour;
      pinStore[at] = colour === null ? next : { ...next, colour };
      return listPins();
    }
    if (route_?.startsWith('/pins/') === true) {
      const id = route_.slice('/pins/'.length);
      if (method === 'PUT') {
        const groupId = (body as { groupId?: string | null } | undefined)?.groupId ?? null;
        if (livePin(id) === null) return pinRefused('no-such-item');
        if (groupId !== null && groupAt(groupId) < 0) return pinRefused('no-such-group');
        if (allPinned().includes(id)) {
          if (groupId === null) return listPins();
          dropPins((p) => p === id);
        } else if (allPinned().length >= MAX_PINS) {
          return pinRefused('too-many');
        }
        if (groupId === null) pinStore.push({ kind: 'pin', id });
        else {
          const g = groupAt(groupId);
          const group = pinStore[g] as Extract<FakePinItem, { kind: 'group' }>;
          pinStore[g] = { ...group, ids: [...group.ids, id] };
        }
        return listPins();
      }
      if (method === 'DELETE') {
        dropPins((p) => p === id);
        return listPins();
      }
    }
    if (route_ === '/fields/roles' && method === 'POST') {
      const names = { todo: 'To-do', done: 'Done', due: 'Due' } as const;
      const types = { todo: 'yesno', done: 'yesno', due: 'date' } as const;
      const out: Record<string, string> = {};
      for (const role of ['todo', 'done', 'due'] as const) {
        const holder =
          fieldDefs.find((f) => f.role === role) ??
          fieldDefs.find((f) => f.role == null && f.type === types[role] && f.name.toLocaleLowerCase() === names[role].toLocaleLowerCase());
        if (holder !== undefined) {
          fieldDefs = fieldDefs.map((f) => (f.fieldId === holder.fieldId ? { ...f, role } : f));
          out[role] = holder.fieldId;
          continue;
        }
        let name: string = names[role];
        for (let n = 2; nameTaken(name, null); n += 1) name = `${names[role]} (${String(n)})`;
        const field: FieldDefinition = {
          fieldId: nextId(),
          name,
          type: types[role],
          options: [],
          scope: { kind: 'all' },
          role,
          position: fieldDefs.length,
          createdAt: now(),
          updatedAt: now(),
        };
        fieldDefs.push(field);
        out[role] = field.fieldId;
      }
      return ok(out);
    }
    if (route_ === '/fields') {
      if (method === 'GET') return ok({ fields: fieldDefs });
      if (method === 'POST') {
        const made = body as {
          name: string;
          type: FieldDefinition['type'];
          options?: string[];
          scope?: FieldDefinition['scope'];
          showName?: boolean;
          icon?: string | null;
        };
        if (nameTaken(made.name, null)) return fieldRefused('name-taken');
        if (made.type === 'choice' && (made.options ?? []).length === 0) return fieldRefused('no-options');
        const field: FieldDefinition = {
          fieldId: nextId(),
          name: made.name.trim(),
          type: made.type,
          options: made.type === 'choice' ? [...(made.options ?? [])] : [],
          scope: made.scope ?? { kind: 'all' },
          showName: made.showName === true,
          icon: made.icon ?? null,
          position: fieldDefs.length,
          createdAt: now(),
          updatedAt: now(),
        };
        fieldDefs.push(field);
        return { status: 201, body: field };
      }
    }
    if (route_ === '/fields/order' && method === 'PUT') {
      const { fieldIds } = body as { fieldIds: string[] };
      if (fieldIds.length !== fieldDefs.length || fieldIds.some((id) => !fieldDefs.some((f) => f.fieldId === id))) {
        return fieldRefused('bad-order');
      }
      fieldDefs = fieldIds.map((id, position) => ({ ...fieldDefs.find((f) => f.fieldId === id)!, position }));
      return { status: 204, body: null };
    }
    const fieldRoute = /^\/fields\/([0-9a-f]{32})(\/usage)?$/.exec(route_ ?? '');
    if (fieldRoute !== null) {
      const field = fieldDefs.find((f) => f.fieldId === fieldRoute[1]);
      if (field === undefined) return fieldRefused('no-such-field');
      if (fieldRoute[2] !== undefined && method === 'GET') return ok({ entries: usageOf(field.fieldId) });
      if (method === 'PATCH') {
        const change = body as Partial<Pick<FieldDefinition, 'name' | 'type' | 'options' | 'scope' | 'showName' | 'icon'>>;
        if (change.name !== undefined && nameTaken(change.name, field.fieldId)) return fieldRefused('name-taken');
        const type = change.type ?? field.type;
        if (type !== field.type && usageOf(field.fieldId) > 0) return fieldRefused('in-use');
        const options = type === 'choice' ? (change.options ?? field.options) : [];
        if (type === 'choice' && options.length === 0) return fieldRefused('no-options');
        const next = { ...field, ...change, name: (change.name ?? field.name).trim(), type, options, updatedAt: now() };
        fieldDefs = fieldDefs.map((f) => (f.fieldId === field.fieldId ? next : f));
        return ok(next);
      }
      if (method === 'DELETE') {
        for (const row of entries.values()) {
          if (row.purgedAt === null) row.bodyState = withValues(row.bodyState, { [field.fieldId]: null });
        }
        fieldDefs = fieldDefs.filter((f) => f.fieldId !== field.fieldId);
        return { status: 204, body: null };
      }
    }

    if (route_ === '/vault/status') {
      return ok({ status: unlocked ? 'unlocked' : 'locked', ...(unlocked && options.readOnlyJournal === true ? { readOnly: true, ...options.readOnlyVersions } : {}) });
    }
    if (route_ === '/keys/check' && method === 'POST') {
      if (options.securityKey === undefined) return { status: 409, body: { error: { code: 'NO_KEY', message: '' } } };
      const asked = body as { keyPin?: string } | undefined;
      if (options.securityKey.pinSet === true && asked?.keyPin === undefined) {
        return { status: 400, body: { error: { code: 'KEY_PIN_REQUIRED', message: '' } } };
      }
      if (options.unlockKeyPin !== undefined && asked?.keyPin !== options.unlockKeyPin) {
        return { status: 401, body: { error: { code: 'KEY_PIN_INVALID', message: '' } } };
      }
      return { status: 204, body: null };
    }
    if (route_ === '/keys/present' && method === 'GET') {
      return ok({ present: presentKey() });
    }
    if (route_ === '/vault/unlock/progress' && method === 'GET') {
      return ok({ waitingForTouch: options.keyWaiting === true });
    }
    if (route_ === '/vault/unlock') {
      const asked = body as { useKey?: boolean; keyPin?: string } | undefined;
      if (asked?.useKey === true) {
        if (options.securityKey === undefined) return { status: 409, body: { error: { code: 'NO_KEY', message: '' } } };
        if (options.securityKey.pinSet === true && options.securityKey.canSkipPin !== true && asked.keyPin === undefined) {
          return { status: 400, body: { error: { code: 'KEY_PIN_REQUIRED', message: '' } } };
        }
        if (options.unlockKeyPin !== undefined && asked.keyPin !== undefined && asked.keyPin !== options.unlockKeyPin) {
          return { status: 401, body: { error: { code: 'KEY_PIN_INVALID', message: '' } } };
        }
      }
      if (options.failUnlock === true) {
        return {
          status: 401,
          body: { error: { code: 'INVALID_CREDENTIALS', message: 'did not open' } },
        };
      }
      if (options.newerJournal === true) {
        return { status: 409, body: { error: { code: 'NEWER_JOURNAL', message: 'this journal was changed by a newer version of Wrenmi Journal' } } };
      }
      unlocked = true;
      if ((body as { recoveryWords?: string } | undefined)?.recoveryWords !== undefined) {
        return ok({ status: 'unlocked', recovered: true });
      }
      return ok({ status: 'unlocked', ...(options.readOnlyJournal === true ? { readOnly: true, ...options.readOnlyVersions } : {}) });
    }
    if (route_ === '/vault/lock') {
      unlocked = false;
      return ok({ status: 'locked' });
    }

    if (route_ === '/vault/usage' && method === 'GET') {
      if (!unlocked) {
        return { status: 401, body: { error: { code: 'VAULT_LOCKED', message: '' } } };
      }
      return ok(usage);
    }

    if (route_ === '/vault/password' && method === 'POST') {
      if (!unlocked) {
        return { status: 401, body: { error: { code: 'VAULT_LOCKED', message: '' } } };
      }
      if (options.passwordChange === 'wrong') {
        return {
          status: 401,
          body: { error: { code: 'INVALID_CREDENTIALS', message: 'did not open' } },
        };
      }
      if (options.passwordChange === 'error') {
        return { status: 500, body: { error: { code: 'INTERNAL', message: '' } } };
      }
      return { status: 204, body: null };
    }

    if (route_ === '/vault/rotate-key' && method === 'POST') {
      if (!unlocked) {
        return { status: 401, body: { error: { code: 'VAULT_LOCKED', message: '' } } };
      }
      if (options.rotate === 'no-headroom' || (options.rotate === 'room-after-tidy' && !tidiedForRotation)) {
        return {
          status: 409,
          body: {
            error: {
              code: 'ROTATION_NO_HEADROOM',
              message: 'this journal is too full for its keys to be replaced',
            },
          },
        };
      }
      unlocked = false;
      if (options.rotate === 'wrong') {
        return {
          status: 401,
          body: { error: { code: 'INVALID_CREDENTIALS', message: 'did not open' } },
        };
      }
      if (options.rotate === 'error') {
        return { status: 500, body: { error: { code: 'INTERNAL', message: '' } } };
      }
      return { status: 204, body: null };
    }

    if (route_ === '/vault/recovery/draft' || route_ === '/vault/recovery/draft/discard') {
      if (!unlocked) return { status: 401, body: { error: { code: 'VAULT_LOCKED', message: '' } } };
      if (route_ === '/vault/recovery/draft/discard') {
        recoveryDraft = false;
        return { status: 204, body: null };
      }
      recoveryDraft = true;
      return ok({ words: Array.from({ length: 24 }, (_, i) => `word${String(i + 1)}`).join(' ') });
    }
    if (route_ === '/vault/recovery' || route_ === '/vault/recovery/remove' || route_ === '/vault/recovery/password') {
      if (!unlocked) {
        return { status: 401, body: { error: { code: 'VAULT_LOCKED', message: '' } } };
      }
      if (route_ === '/vault/recovery/password') return { status: 204, body: null };
      if ((body as { password?: string }).password === 'wrong') {
        return { status: 401, body: { error: { code: 'INVALID_CREDENTIALS', message: '' } } };
      }
      if (route_ === '/vault/recovery') {
        if ((body as { fromDraft?: boolean }).fromDraft === true) {
          if (!recoveryDraft) return { status: 409, body: { error: { code: 'INVALID_REQUEST', message: '' } } };
          recoveryDraft = false;
        }
        recoveryMade = true;
        return ok({ words: Array.from({ length: 24 }, (_, i) => `word${String(i + 1)}`).join(' ') });
      }
      recoveryMade = false;
      return ok({ keys: keyList(), recoveryWords: false, present: null });
    }
    if (route_ === '/vault/keys/prepare' && method === 'POST') {
      if (!unlocked) return { status: 401, body: { error: { code: 'VAULT_LOCKED', message: '' } } };
      if (options.securityKey === undefined) return { status: 409, body: { error: { code: 'NO_KEY', message: '' } } };
      if (options.securityKey.refuse !== undefined) {
        return { status: 409, body: { error: { code: options.securityKey.refuse, message: '' } } };
      }
      const asked = body as { keyPin?: string } | undefined;
      if (options.securityKey.pinSet === true && asked?.keyPin === undefined) {
        return { status: 400, body: { error: { code: 'KEY_PIN_REQUIRED', message: '' } } };
      }
      return { status: 204, body: null };
    }
    if (route_ === '/vault/keys' || route_ === '/vault/keys/remove' || route_ === '/vault/keys/touch-only' || route_ === '/vault/keys/name') {
      if (!unlocked) {
        return { status: 401, body: { error: { code: 'VAULT_LOCKED', message: '' } } };
      }
      const bare = presentKey();
      const present = bare === null ? null : { ...bare, alreadyAdded: options.securityKey?.alreadyAdded === true && !swapped };
      const reply = (extra: object = {}) => ({
        status: 200,
        body: { keys: keyList(), recoveryWords: recoveryMade, present, ...extra },
      });
      if (method === 'GET') return reply();
      const asked = body as { password?: string; keyPin?: string; id?: number };
      const refuse = (code: string, status = 409) => ({ status, body: { error: { code, message: '' } } });
      if (asked.password === 'wrong') return refuse('INVALID_CREDENTIALS', 401);
      if (options.securityKey?.refuse !== undefined) return refuse(options.securityKey.refuse);
      if (route_ === '/vault/keys') {
        if (asked.password === 'in use') return refuse('PASSWORD_IN_USE');
        if (securityKeys.length > 0 && !confirmedForNewKey) return refuse('CONFIRM_KEY_AGAIN');
        confirmedForNewKey = false;
        if (present === null) return refuse('NO_KEY');
        if (present.alreadyAdded) return refuse('KEY_ALREADY_ADDED');
        if (present.pinSet && asked.keyPin === undefined) return refuse('KEY_PIN_REQUIRED', 400);
        if (securityKeys.length >= 3) return refuse('KEY_LIMIT');
        if ((body as { thenAnother?: boolean }).thenAnother === true) confirmedForNewKey = true;
        const addedAt = Date.UTC(2026, 10, 17) + securityKeys.length;
        securityKeys.push(addedAt);
        const named = (body as { name?: string }).name?.trim();
        if (named !== undefined && named !== '') keyNames.set(addedAt, named);
        return reply();
      }
      if (asked.id === undefined || securityKeys[asked.id] === undefined) return refuse('NOT_FOUND', 404);
      if (route_ === '/vault/keys/name') {
        const named = ((body as { name?: string }).name ?? '').trim();
        if (named === '') keyNames.delete(securityKeys[asked.id]!);
        else keyNames.set(securityKeys[asked.id]!, named);
        return reply();
      }
      if (route_ === '/vault/keys/touch-only') {
        const wanted = (body as { touchOnly?: boolean }).touchOnly === true;
        if (present === null) return refuse('KEY_NOT_PRESENT');
        if (present.pinSet && asked.keyPin === undefined) return refuse('KEY_PIN_REQUIRED', 400);
        if (wanted && !present.canSkipPin) return refuse('KEY_ASKS_PIN_NOW');
        touchOnlyKeys[asked.id] = wanted;
        return reply();
      }
      keyNames.delete(securityKeys[asked.id]!);
      securityKeys.splice(asked.id, 1);
      touchOnlyKeys = touchOnlyKeys.filter((_, i) => i !== asked.id);
      return reply({ passwordAdded: false });
    }

    if (route_ === '/vault/verify-password' && method === 'POST') {
      if (!unlocked) {
        return { status: 401, body: { error: { code: 'VAULT_LOCKED', message: '' } } };
      }
      const tried = (body as { password?: string } | undefined)?.password;
      if (options.resizeRefuses === true || tried === undefined || tried === 'wrong') {
        return { status: 401, body: { error: { code: 'INVALID_CREDENTIALS', message: 'did not open' } } };
      }
      if ((body as { forNewKey?: boolean }).forNewKey === true) {
        confirmedForNewKey = true;
        if (options.securityKey?.swappedAfterConfirm === true) swapped = true;
      }
      return { status: 204, body: null };
    }

    if (route_ === '/vault/resize' && method === 'POST') {
      if (!unlocked) {
        return { status: 401, body: { error: { code: 'VAULT_LOCKED', message: '' } } };
      }
      if (options.resizeRefuses === true || (body as { password?: string } | undefined)?.password === undefined) {
        return { status: 401, body: { error: { code: 'INVALID_CREDENTIALS', message: 'did not open' } } };
      }
      unlocked = false;
      if (options.failResize === 'CONTAINER_IN_USE') {
        return {
          status: 409,
          body: { error: { code: 'CONTAINER_IN_USE', message: 'another program has the container open' } },
        };
      }
      if (options.failResize === true) {
        return {
          status: 500,
          body: { error: { code: 'RESIZE_FAILED', message: 'the container could not be resized' } },
        };
      }
      return ok({
        perVaultBytes: usage.nextSize.perVaultBytes,
        textEntries: usage.nextSize.textEntries,
        containerBytes: usage.nextSize.nominalBytes,
        addedBytes: usage.nextSize.nominalBytes - 524_288_000,
        keptPrevious: guidance.keepPreviousContainer,
      });
    }

    if (route_ === '/vault/creation-options' && method === 'GET') {
      return ok(CREATION_OPTIONS);
    }

    if (route_ === '/vault/export/lock-passphrase' && method === 'POST') {
      return ok({ passphrase: 'ritual sponsor mango velvet tribe olive' });
    }

    if (route_ === '/vault/destination-check' && method === 'POST') {
      const asked = body as { containerBytes?: number; kind?: string } | undefined;
      const wanted = asked?.containerBytes ?? 0;
      const needed = (asked?.kind ?? 'container') === 'container' ? Math.ceil(wanted * 1.05) : wanted;
      const answers: Record<string, { verdict: string; freeBytes: number | null }> = {
        ok: { verdict: 'ok', freeBytes: 40 * 1024 * 1024 * 1024 },
        exists: { verdict: 'exists', freeBytes: null },
        'no-room': { verdict: 'no-room', freeBytes: Math.floor(needed * 0.99) },
        unwritable: { verdict: 'unwritable', freeBytes: null },
        'not-empty': { verdict: 'not-empty', freeBytes: null },
        'no-free-space-figure': { verdict: 'ok', freeBytes: null },
        'too-large': { verdict: 'too-large', freeBytes: 40 * 1024 * 1024 * 1024 },
      };
      const answer = answers[options.destination ?? 'ok'];
      return ok({
        ...answer,
        neededBytes: needed,
        ...(answer?.verdict === 'too-large' ? { fileLimitBytes: 2 ** 32 - 1 } : {}),
      });
    }

    if (route_ === '/vault/kept-copies' && method === 'POST') {
      return ok({ keptBy: options.keptBy ?? null });
    }

    if (route_ === '/vault/name-advice' && method === 'POST') {
      const name = (body as { name?: string } | undefined)?.name ?? '';
      const dot = name.lastIndexOf('.');
      const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
      if (extension === 'jpg' || extension === 'pdf' || extension === 'png') {
        return ok({
          verdict: 'claims-a-format',
          extension,
          message: `This claims to be a .${extension}, and a container is not one.`,
        });
      }
      return ok({ verdict: 'ok', message: '' });
    }

    if (route_ === '/vault/create/progress' && method === 'GET') {
      return ok(progress);
    }

    if (route_ === '/vault/create/draft' && method === 'POST') {
      planned = new Set();
      plannedWords = new Set();
      return { status: 204, body: null };
    }
    if (route_ === '/vault/create/draft/discard' && method === 'POST') {
      planned = new Set();
      plannedWords = new Set();
      return { status: 204, body: null };
    }
    if (route_ === '/vault/create/draft/key' && method === 'POST') {
      const asked = body as { journal: number; keyPin?: string };
      const present = presentKey();
      if (present === null) return { status: 409, body: { error: { code: 'NO_KEY', message: '' } } };
      if (present.pinSet && asked.keyPin === undefined) return { status: 400, body: { error: { code: 'KEY_PIN_REQUIRED', message: '' } } };
      if (present.pinSet && options.unlockKeyPin !== undefined && asked.keyPin !== options.unlockKeyPin) {
        return { status: 400, body: { error: { code: 'KEY_PIN_INVALID', message: '' } } };
      }
      planned.add(asked.journal);
      return { status: 204, body: null };
    }
    if (route_ === '/vault/create/draft/key/remove' && method === 'POST') {
      planned.delete((body as { journal: number }).journal);
      return { status: 204, body: null };
    }
    if (route_ === '/vault/create/draft/words' && method === 'POST') {
      const journal = (body as { journal: number }).journal;
      plannedWords.add(journal);
      return ok({ words: Array.from({ length: 24 }, (_w, n) => `plan${String(journal + 1)}x${String(n + 1)}`).join(' ') });
    }
    if (route_ === '/vault/create/draft/words/remove' && method === 'POST') {
      plannedWords.delete((body as { journal: number }).journal);
      return { status: 204, body: null };
    }

    if (route_ === '/vault/create' && method === 'POST') {
      const request = body as
        | {
            path?: string;
            passwords?: string[];
            presetId?: string;
            containerBytes?: number;
            withKey?: boolean[];
            keyFrom?: (number | null)[];
            recoveryWords?: boolean[];
            wordsFrom?: (number | null)[];
          }
        | undefined;
      const count = request?.passwords?.length ?? 0;
      if (count < 1) return { status: 400, body: { error: { code: 'INVALID_REQUEST', message: '' } } };
      for (let i = 0; i < count; i += 1) {
        if (request?.withKey?.[i] === true && !planned.has(request.keyFrom?.[i] ?? i)) {
          return { status: 400, body: { error: { code: 'INVALID_REQUEST', message: '' } } };
        }
      }
      const fromPlan = (i: number): number | null | undefined => request?.wordsFrom?.[i];
      for (let i = 0; i < count; i += 1) {
        const from = fromPlan(i);
        if (request?.recoveryWords?.[i] === true && from !== undefined && from !== null && !plannedWords.has(from)) {
          return { status: 400, body: { error: { code: 'INVALID_REQUEST', message: '' } } };
        }
      }
      planned = new Set();
      plannedWords = new Set();
      const words = (request?.passwords ?? []).map((_, i) =>
        request?.recoveryWords?.[i] === true && (fromPlan(i) ?? null) === null
          ? Array.from({ length: 24 }, (_w, n) => `word${String(i + 1)}x${String(n + 1)}`).join(' ')
          : null,
      );
      return {
        status: 201,
        body: {
          path: request?.path ?? '',
          ...createdSize(request),
          vaultCount: count,
          ...(words.some((w) => w !== null) ? { recoveryWords: words } : {}),
        },
      };
    }

    if (route_ === '/entries/tags' && method === 'GET') {
      const all = new Set<string>();
      for (const row of entries.values()) {
        if (row.deletedAt !== null || row.purgedAt !== null) continue;
        for (const tag of row.tags) all.add(tag);
      }
      for (const file of stored.values()) for (const tag of file.details?.tags ?? []) all.add(tag);
      const tags = [...all].sort();
      const foldOf = (tag: string): string => tag.normalize('NFC').trim().toLocaleLowerCase('en-US');
      const colours: Record<string, string> = {};
      for (const tag of tags) {
        const colour = tagColours.get(foldOf(tag));
        if (colour !== undefined) colours[tag] = colour;
      }
      const icons: Record<string, string> = {};
      for (const tag of tags) {
        const icon = tagIcons.get(foldOf(tag));
        if (icon !== undefined) icons[tag] = icon;
      }
      return ok({ tags, colours, icons });
    }

    const fold = (tag: string): string => tag.normalize('NFC').trim().toLocaleLowerCase('en-US');
    const carrying = (tag: string) =>
      [...entries.values()].filter(
        (row) => row.purgedAt === null && row.tags.some((one) => fold(one) === fold(tag)),
      );
    if (route_ === '/entries/tags/overview' && method === 'GET') {
      const found = new Map<string, { name: string; live: number; trashed: number; files: number; colour: string | null; icon: string | null }>();
      const at = (name: string) => {
        let tag = found.get(fold(name));
        if (tag === undefined) {
          tag = { name, live: 0, trashed: 0, files: 0, colour: tagColours.get(fold(name)) ?? null, icon: tagIcons.get(fold(name)) ?? null };
          found.set(fold(name), tag);
        }
        return tag;
      };
      for (const row of entries.values()) {
        if (row.purgedAt !== null) continue;
        for (const name of row.tags) {
          const tag = at(name);
          if (row.deletedAt === null) tag.live += 1;
          else tag.trashed += 1;
        }
      }
      for (const file of stored.values()) for (const name of file.details?.tags ?? []) at(name).files += 1;
      return ok({ tags: [...found.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) });
    }
    if (route_ === '/entries/tags/usage' && method === 'GET') {
      const rows = carrying(params.get('tag') ?? '');
      return ok({
        live: rows.filter((row) => row.deletedAt === null).length,
        trashed: rows.filter((row) => row.deletedAt !== null).length,
      });
    }
    if (route_ === '/entries/tags/delete' && method === 'POST') {
      const tag = (body as { tag?: string } | undefined)?.tag ?? '';
      const rows = carrying(tag);
      for (const row of rows) row.tags = row.tags.filter((one) => fold(one) !== fold(tag));
      tagColours.delete(fold(tag));
      return ok({ entries: rows.length });
    }
    if (route_ === '/entries/tags/rename' && method === 'POST') {
      const { from = '', to = '' } = (body ?? {}) as { from?: string; to?: string };
      const name = to.trim();
      if (name === '' || name.includes(',')) return { status: 400, body: { error: { code: 'INVALID_REQUEST', message: '' } } };
      const rows = carrying(from);
      for (const row of rows) {
        const rest = row.tags.filter((one) => fold(one) !== fold(from) && fold(one) !== fold(name));
        row.tags = [...rest, name];
      }
      const moving = tagColours.get(fold(from));
      if (fold(from) !== fold(name)) {
        tagColours.delete(fold(from));
        if (moving !== undefined && !tagColours.has(fold(name))) tagColours.set(fold(name), moving);
      }
      return ok({ entries: rows.length });
    }
    if (route_ === '/entries/tags/icon' && method === 'POST') {
      const { tag = '', icon = null } = (body ?? {}) as { tag?: string; icon?: string | null };
      if (carrying(tag).length === 0) return { status: 404, body: { error: { code: 'NOT_FOUND', message: '' } } };
      if (icon === null) tagIcons.delete(fold(tag));
      else tagIcons.set(fold(tag), icon);
      return { status: 204, body: null };
    }
    const iconFor = /^\/(notebooks|entries)\/([0-9a-f]{32})\/icon$/.exec(route_ ?? '');
    if (iconFor !== null && method === 'PUT') {
      const { icon = null } = (body ?? {}) as { icon?: string | null };
      if (icon !== null && !ICON.test(icon)) return { status: 400, body: { error: { code: 'INVALID_REQUEST', message: '' } } };
      if (iconFor[1] === 'notebooks') {
        if (!notebooks.has(iconFor[2]!)) return notFound();
        if (icon === null) notebookIcons.delete(iconFor[2]!);
        else notebookIcons.set(iconFor[2]!, icon);
        return { status: 204, body: null };
      }
      const row = entries.get(iconFor[2]!);
      if (row === undefined || row.purgedAt !== null) return notFound();
      const doc = new Y.Doc();
      if (row.bodyState !== '') Y.applyUpdate(doc, fromBase64(row.bodyState));
      if (icon === null) doc.getMap(ENTRY_META_FIELD).delete(ICON_KEY);
      else doc.getMap(ENTRY_META_FIELD).set(ICON_KEY, icon);
      row.bodyState = base64Of(Y.encodeStateAsUpdate(doc));
      return ok({ docId: row.docId, icon });
    }
    if (route_ === '/entries/tags/colour' && method === 'POST') {
      const { tag = '', colour = null } = (body ?? {}) as { tag?: string; colour?: string | null };
      if (carrying(tag).length === 0) return { status: 404, body: { error: { code: 'NOT_FOUND', message: '' } } };
      if (colour === null) tagColours.delete(fold(tag));
      else tagColours.set(fold(tag), colour);
      return { status: 204, body: null };
    }

    if (route_ === '/entries/search') {
      const words = (params.get('q') ?? '')
        .replace(/["*]/g, ' ')
        .toLowerCase()
        .split(/\s+/)
        .filter((word) => word !== '');
      const notebooksWanted = params.getAll('notebook');
      const tagsWanted = params.getAll('tag');
      const field = params.get('dateField') === 'updated' ? 'updatedAt' : 'createdAt';
      const from = params.get('from') === null ? null : Number(params.get('from'));
      const to = params.get('to') === null ? null : Number(params.get('to'));
      const pictures = params.getAll('attachment').includes('picture');
      const fieldsWanted = params.getAll('field').map((raw) => ({
        fieldId: raw.slice(0, 32),
        value: raw.length > 32 ? raw.slice(33).trim().toLowerCase() : null,
      }));
      const fold = (v: unknown): string[] =>
        typeof v === 'object' && v !== null
          ? Object.values(v).filter((p): p is string => typeof p === 'string').map((p) => p.trim().toLowerCase())
          : [String(v).trim().toLowerCase()];
      if (
        words.length === 0 &&
        notebooksWanted.length === 0 &&
        tagsWanted.length === 0 &&
        from === null &&
        to === null &&
        !pictures &&
        fieldsWanted.length === 0
      ) {
        return { status: 400, body: { error: { code: 'INVALID_REQUEST', message: 'request did not match the contract' } } };
      }
      const escaped = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const startsWord = (text: string, word: string) =>
        new RegExp(`(^|[^\\p{L}\\p{N}])${escaped(word)}`, 'iu').test(text);
      const matched = [...entries.values()]
        .filter((r) => r.deletedAt === null && r.purgedAt === null)
        .map((r) => ({ r, preview: previewOf(r.bodyState) }))
        .filter(({ r, preview }) => words.every((word) => startsWord(r.title, word) || startsWord(preview.excerpt, word)))
        .filter(({ r }) => notebooksWanted.length === 0 || notebooksWanted.includes(r.notebookId ?? ''))
        .filter(({ r }) =>
          tagsWanted.every((tag) => [...r.tags, ...fileTagsOf(r.bodyState)].some((one) => one.toLowerCase() === tag.toLowerCase())),
        )
        .filter(({ r }) => (from === null || r[field] >= from) && (to === null || r[field] < to))
        .filter(({ r }) => !pictures || picturesOf(r.bodyState).length > 0)
        .filter(({ r }) => {
          const values = fieldValuesIn(fromBase64(r.bodyState));
          return fieldsWanted.every(
            ({ fieldId, value }) => fieldId in values && (value === null || fold(values[fieldId]).includes(value)),
          );
        })
        .sort((a, b) => {
          const titled = (x: Row) => (words.length > 0 && words.every((word) => startsWord(x.title, word)) ? 0 : 1);
          return titled(a.r) - titled(b.r) || b.r[field] - a.r[field];
        });
      const offset = Number(params.get('offset') ?? 0);
      const limit = Number(params.get('limit') ?? 50);
      const mark = (text: string) =>
        words.reduce(
          (marked, word) => marked.replace(new RegExp(`(^|[^\\p{L}\\p{N}])(${escaped(word)}[\\p{L}\\p{N}]*)`, 'giu'), `$1${MATCH_OPEN}$2${MATCH_CLOSE}`),
          text,
        );
      const hits = matched.slice(offset, offset + limit).map(({ r, preview }) => ({
        docId: r.docId,
        title: r.title,
        snippet: words.length === 0 ? preview.excerpt : mark(preview.excerpt),
        score: 1,
        tags: r.tags,
        fileTags: fileTagsOf(r.bodyState),
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        notebookId: r.notebookId,
      }));
      return ok({ hits, total: matched.length });
    }

    if (route_ === '/entries') {
      if (method === 'GET') {
        const wantTrash = params.get('deleted') === 'true';
        const tag = params.get('tag');
        const rows = [...entries.values()]
          .filter((r) => r.purgedAt === null)
          .filter((r) => (wantTrash ? r.deletedAt !== null : r.deletedAt === null))
          .filter((r) => tag === null || r.tags.includes(tag) || blobIdsIn(r.bodyState).some((id) => stored.get(id)?.details?.tags.includes(tag) === true))
          .sort((a, b) => b.updatedAt - a.updatedAt);
        return ok({
          entries: rows.map((row) => ({ ...withTodo(summary(row), row, fieldDefs), fileTags: fileTagsOf(row.bodyState) })),
          nextCursor: null,
        });
      }
      if (method === 'POST') {
        const made = body as { title?: string; bodyState?: string; tags?: string[]; notebookId?: string };
        const into = made.notebookId ?? '';
        if (!notebooks.has(into)) return refusedNotebook('no-such-notebook');
        if (notebooks.get(into)?.role != null) return refusedNotebook('system-notebook');
        const row: Row = {
          docId: nextId(),
          title: made.title ?? '',
          bodyState: made.bodyState ?? '',
          tags: made.tags ?? [],
          createdAt: now(),
          updatedAt: now(),
          notebookId: into,
          trashedWith: null,
          deletedAt: null,
          purgedAt: null,
        };
        entries.set(row.docId, row);
        return ok({ docId: row.docId });
      }
    }

    const liveBooks = () => [...notebooks.values()].filter((n) => n.deletedAt === null);
    const liveSubtree = (id: string): string[] => {
      const found = [id];
      const walk = (parent: string, depth: number): void => {
        if (depth > MAX_NOTEBOOK_DEPTH) return;
        for (const child of liveBooks().filter((n) => n.parentId === parent)) {
          found.push(child.docId);
          walk(child.docId, depth + 1);
        }
      };
      walk(id, 1);
      return found;
    };
    const liveEntriesIn = (ids: readonly string[]) =>
      [...entries.values()].filter(
        (r) => r.deletedAt === null && r.purgedAt === null && ids.includes(r.notebookId ?? ''),
      );

    const bookDepth = (id: string | null): number => {
      let depth = 0;
      let at = id;
      while (at !== null && depth <= MAX_NOTEBOOK_DEPTH) {
        depth += 1;
        at = notebooks.get(at)?.parentId ?? null;
      }
      return depth;
    };
    const subtreeDepth = (id: string): number => {
      const children = liveBooks().filter((n) => n.parentId === id);
      return 1 + Math.max(0, ...children.map((c) => subtreeDepth(c.docId)));
    };
    const isBeneath = (candidate: string | null, of: string): boolean => {
      let at = candidate;
      for (let step = 0; at !== null && step <= MAX_NOTEBOOK_DEPTH + 1; step += 1) {
        if (at === of) return true;
        at = notebooks.get(at)?.parentId ?? null;
      }
      return false;
    };
    const refused = refusedNotebook;

    if (route_ === '/notebooks') {
      if (method === 'GET') {
        const wantTrash = params.get('deleted') === 'true';
        return ok({
          notebooks: [...notebooks.values()]
            .filter((n) => (wantTrash ? n.deletedAt !== null : n.deletedAt === null))
            .map((n) => ({
              docId: n.docId,
              title: n.title,
              parentId: n.parentId,
              createdAt: n.createdAt,
              updatedAt: n.updatedAt,
              role: n.role,
              icon: notebookIcons.get(n.docId) ?? null,
              position: n.position ?? null,
            })),
        });
      }
      if (method === 'POST') {
        const made = body as { title?: string; parentId?: string | null };
        const parentId = made.parentId ?? null;
        if (parentId !== null && !notebooks.has(parentId)) return refused('no-such-parent');
        if (parentId !== null && notebooks.get(parentId)?.role != null) {
          return refused('system-notebook');
        }
        if (bookDepth(parentId) + 1 > MAX_NOTEBOOK_DEPTH) return refused('too-deep');
        const book = {
          docId: nextId(),
          title: made.title ?? '',
          parentId,
          createdAt: now(),
          updatedAt: now(),
          deletedAt: null,
          trashedWith: null,
          role: null,
        };
        notebooks.set(book.docId, book);
        return ok({ docId: book.docId });
      }
    }

    const contents = /^\/notebooks\/([0-9a-f]+)\/contents$/.exec(route_ ?? '');
    if (contents !== null && method === 'GET') {
      const id = contents[1] ?? '';
      if (!notebooks.has(id)) return refusedNotebook('no-such-notebook');
      const descendants: { docId: string; title: string; depth: number; entries: number }[] = [];
      const walk = (parent: string, depth: number): void => {
        if (depth > MAX_NOTEBOOK_DEPTH) return;
        for (const child of liveBooks()
          .filter((n) => n.parentId === parent)
          .sort((a, b) => a.title.localeCompare(b.title))) {
          descendants.push({
            docId: child.docId,
            title: child.title,
            depth,
            entries: liveEntriesIn([child.docId]).length,
          });
          walk(child.docId, depth + 1);
        }
      };
      walk(id, 1);
      const directEntries = liveEntriesIn([id]).length;
      return ok({
        directEntries,
        totalEntries: directEntries + descendants.reduce((sum, d) => sum + d.entries, 0),
        descendants,
      });
    }

    const purgeBook = /^\/notebooks\/([0-9a-f]+)\/purge$/.exec(route_ ?? '');
    if (purgeBook !== null && method === 'POST') {
      const id = purgeBook[1] ?? '';
      const book = notebooks.get(id);
      if (book === undefined || book.deletedAt === null) return notFound();
      const limit = (body as { limit?: number } | undefined)?.limit ?? Number.MAX_SAFE_INTEGER;
      const swept = [...entries.values()].filter((row) => row.trashedWith === id && row.purgedAt === null);
      for (const row of swept.slice(0, limit)) row.purgedAt = now();
      const done = swept.length <= limit;
      if (done) {
        for (const other of [...notebooks.values()]) {
          if (other.trashedWith === id) notebooks.delete(other.docId);
        }
        notebooks.delete(id);
      }
      return ok({ entries: Math.min(swept.length, limit), done });
    }

    const dissolveBook = /^\/notebooks\/([0-9a-f]+)\/dissolve$/.exec(route_ ?? '');
    if (dissolveBook !== null && method === 'POST') {
      const id = dissolveBook[1] ?? '';
      const book = notebooks.get(id);
      if (book === undefined || book.deletedAt !== null) return refusedNotebook('no-such-notebook');
      if (book.role !== null) return refused('system-notebook');
      const children = liveBooks().filter((n) => n.parentId === id);
      for (const child of children) child.parentId = book.parentId;
      const direct = liveEntriesIn([id]);
      let entriesTo: string | null = book.parentId;
      if (entriesTo === null && direct.length > 0) {
        const shelter = liveBooks().find((n) => n.role === 'uncategorised');
        if (shelter !== undefined) entriesTo = shelter.docId;
        else {
          entriesTo = nextId();
          notebooks.set(entriesTo, {
            docId: entriesTo,
            title: 'Uncategorised',
            parentId: null,
            createdAt: now(),
            updatedAt: now(),
            deletedAt: null,
            trashedWith: null,
            role: 'uncategorised',
          });
        }
      }
      for (const row of direct) if (entriesTo !== null) row.notebookId = entriesTo;
      notebooks.delete(id);
      return ok({ entries: direct.length, notebooks: children.length, entriesTo: direct.length > 0 ? entriesTo : null });
    }

    const restoreBook = /^\/notebooks\/([0-9a-f]+)\/restore$/.exec(route_ ?? '');
    if (restoreBook !== null && method === 'POST') {
      const id = restoreBook[1] ?? '';
      const book = notebooks.get(id);
      if (book === undefined || book.deletedAt === null) return notFound();
      let at = book.parentId;
      for (let step = 0; at !== null && step <= MAX_NOTEBOOK_DEPTH + 1; step += 1) {
        const above = notebooks.get(at);
        if (above === undefined) break;
        above.deletedAt = null;
        above.trashedWith = null;
        at = above.parentId;
      }
      book.deletedAt = null;
      book.trashedWith = null;
      for (const other of notebooks.values()) {
        if (other.trashedWith === id) {
          other.deletedAt = null;
          other.trashedWith = null;
        }
      }
      for (const row of entries.values()) {
        if (row.trashedWith === id) {
          row.deletedAt = null;
          row.trashedWith = null;
        }
      }
      return ok({});
    }

    const placeBook = /^\/notebooks\/([0-9a-f]+)\/place$/.exec(route_ ?? '');
    if (placeBook !== null && method === 'POST') {
      const id = placeBook[1] ?? '';
      const book = notebooks.get(id);
      if (book === undefined || book.deletedAt !== null) return refused('no-such-notebook');
      const { parentId, order } = body as { parentId: string | null; order: string[] };
      if (parentId !== book.parentId && parentId !== null) {
        if (!notebooks.has(parentId)) return refused('no-such-parent');
        if (parentId === id || isBeneath(parentId, id)) return refused('cycle');
        if (bookDepth(parentId) + subtreeDepth(id) > MAX_NOTEBOOK_DEPTH) return refused('too-deep');
      }
      book.parentId = parentId;
      const children = [...notebooks.values()].filter((n) => n.parentId === parentId && n.deletedAt === null).map((n) => n.docId);
      const listed = [...new Set(order)].filter((one) => children.includes(one));
      [...listed, ...children.filter((one) => !listed.includes(one))].forEach((one, at) => {
        notebooks.get(one)!.position = at;
      });
      return ok({});
    }

    const oneBook = /^\/notebooks\/([0-9a-f]+)$/.exec(route_ ?? '');
    if (oneBook !== null) {
      const id = oneBook[1] ?? '';
      const book = notebooks.get(id);
      if (book === undefined) return notFound();
      if (method === 'PATCH') {
        const change = body as { title?: string; parentId?: string | null };
        if (change.title !== undefined && book.role !== null) return refused('system-notebook');
        if (change.title !== undefined) book.title = change.title;
        if ('parentId' in change) {
          const parentId = change.parentId ?? null;
          if (parentId !== null) {
            if (!notebooks.has(parentId)) return refused('no-such-parent');
            if (isBeneath(parentId, id)) return refused('cycle');
            if (bookDepth(parentId) + subtreeDepth(id) > MAX_NOTEBOOK_DEPTH) {
              return refused('too-deep');
            }
          }
          book.parentId = parentId;
          book.position = null;
        }
        book.updatedAt = now();
        return ok({});
      }
      if (method === 'DELETE') {
        if (params.get('permanent') === 'true') {
          if (book.deletedAt === null) return notFound();
          for (const other of [...notebooks.values()]) {
            if (other.trashedWith === id) notebooks.delete(other.docId);
          }
          for (const row of entries.values()) {
            if (row.trashedWith === id) row.purgedAt = now();
          }
          notebooks.delete(id);
          return ok({});
        }
        const subtree = liveSubtree(id);
        const inside = liveEntriesIn(subtree);
        for (const swept of subtree) {
          const node = notebooks.get(swept);
          if (node === undefined) continue;
          node.deletedAt = now();
          node.trashedWith = swept === id ? null : id;
        }
        for (const row of inside) {
          row.deletedAt = now();
          row.trashedWith = id;
        }
        return ok({});
      }
    }

    const place = /^\/entries\/([0-9a-f]+)\/notebook$/.exec(route_ ?? '');
    if (place !== null && method === 'PUT') {
      const row = entries.get(place[1] ?? '');
      if (row === undefined || row.purgedAt !== null) return notFound();
      const to = (body as { notebookId?: string }).notebookId ?? '';
      if (!notebooks.has(to)) return refused('no-such-parent');
      row.notebookId = to;
      return ok({});
    }

    const sectioned = /^\/entries\/([0-9a-f]{32})\/sections$/.exec(route_ ?? '');
    if (sectioned !== null && (method === 'GET' || method === 'POST')) {
      const row = entries.get(sectioned[1] ?? '');
      if (row === undefined || row.purgedAt !== null || (method === 'POST' && row.deletedAt !== null)) return notFound();
      const read = sectionsOfBody(row.bodyState, method === 'POST');
      row.bodyState = read.bodyState;
      return { status: 200, body: { sections: read.sections } };
    }

    const dated = /^\/entries\/([0-9a-f]+)\/dates$/.exec(route_ ?? '');
    if (dated !== null && method === 'PUT') {
      const row = entries.get(dated[1] ?? '');
      if (row === undefined || row.purgedAt !== null) return notFound();
      const asked = body as { createdAt?: number; updatedAt?: number };
      if (asked.createdAt === undefined && asked.updatedAt === undefined) {
        return {
          status: 400,
          body: { error: { code: 'BAD_REQUEST', message: 'no dates were given' } },
        };
      }
      const createdAt = asked.createdAt ?? row.createdAt;
      const updatedAt = asked.updatedAt ?? row.updatedAt;
      if (updatedAt < createdAt) {
        return {
          status: 400,
          body: {
            error: {
              code: 'BAD_REQUEST',
              message: 'an entry cannot have been last edited before it was created',
            },
          },
        };
      }
      row.createdAt = createdAt;
      row.updatedAt = updatedAt;
      return ok(detail(row));
    }

    const allVersions = (): FakeVersion[] => [...versions.values()].flat();
    if (route_ === '/entries/versions' && method === 'GET') {
      const all = allVersions();
      return ok({ count: all.length, byteLength: all.reduce((sum, v) => sum + v.byteLength, 0) });
    }
    if (route_ === '/entries/versions' && method === 'DELETE') {
      const forgotten = allVersions().length;
      versions.clear();
      return ok({ forgotten });
    }
    if (route_ === '/entries/versions/by-entry' && method === 'GET') {
      const listed = [...versions.entries()]
        .map(([docId, kept]) => ({ docId, row: entries.get(docId), kept }))
        .filter(({ row, kept }) => row !== undefined && row.purgedAt === null && kept.length > 0)
        .map(({ docId, row, kept }) => ({
          docId,
          title: row!.title,
          trashed: row!.deletedAt !== null,
          count: kept.length,
          byteLength: kept.reduce((sum, v) => sum + v.byteLength, 0),
        }))
        .sort((a, b) => b.byteLength - a.byteLength);
      return ok({ entries: listed });
    }
    if (route_ === '/entries/trash/usage' && method === 'GET') {
      const some = params.getAll('entry');
      const books = params.getAll('notebook');
      const whole = some.length === 0 && books.length === 0;
      const trashed = [...entries.values()]
        .filter((r) => r.deletedAt !== null && r.purgedAt === null)
        .filter((r) => whole || some.includes(r.docId) || (r.trashedWith !== null && books.includes(r.trashedWith)));
      const going = new Set(trashed.map((r) => r.docId));
      const shownElsewhere = new Set(
        [...entries.values()].filter((r) => r.purgedAt === null && !going.has(r.docId)).flatMap((r) => blobIdsIn(r.bodyState)),
      );
      const linked = [...new Set(trashed.flatMap((r) => blobIdsIn(r.bodyState)))];
      const files = linked.filter((id) => !shownElsewhere.has(id));
      return ok({
        count: trashed.length,
        byteLength: trashed.reduce((sum, r) => sum + r.title.length + Math.floor((r.bodyState.length * 3) / 4), 0),
        files: files.length,
        fileBytes: files.reduce((sum, id) => sum + (stored.get(id)?.byteLength ?? 0), 0),
        keptFiles: linked.length - files.length,
      });
    }
    const history = /^\/entries\/([0-9a-f]{32})\/versions(?:\/([0-9a-f]{32})(\/restore)?)?$/.exec(route_ ?? '');
    if (history !== null) {
      const docId = history[1] ?? '';
      const row = entries.get(docId);
      if (row === undefined || row.purgedAt !== null) return notFound();
      const kept = versions.get(docId) ?? [];
      const summaryOf = (v: FakeVersion) => ({ versionId: v.versionId, takenAt: v.takenAt, reason: v.reason, byteLength: v.byteLength });
      if (history[2] === undefined) {
        const listed = kept.map((v, i) => {
          const after = i === 0 ? row : kept[i - 1]!;
          const words = v.title !== after.title || plainMarkdown(v.bodyState) !== plainMarkdown(after.bodyState);
          return { ...summaryOf(v), changes: { words, fields: [], icon: false } };
        });
        if (method === 'GET') return ok({ versions: listed });
        if (method === 'DELETE') {
          versions.delete(docId);
          return ok({ forgotten: kept.length });
        }
      }
      const version = kept.find((v) => v.versionId === history[2]);
      if (version === undefined) return notFound();
      if (history[3] === undefined && method === 'DELETE') {
        versions.set(docId, kept.filter((v) => v !== version));
        return ok({ forgotten: 1 });
      }
      if (history[3] === undefined && method === 'GET') {
        return ok({
          ...summaryOf(version),
          title: version.title,
          markdown: plainMarkdown(version.bodyState),
          current: { title: row.title, markdown: plainMarkdown(row.bodyState) },
          compared: fakeCompared(version, row),
        });
      }
      if (history[3] !== undefined && method === 'POST') {
        keepVersion(row, 'restore');
        row.title = version.title;
        row.bodyState = version.bodyState;
        row.updatedAt = now();
        return ok(detail(row));
      }
    }

    const asMarkdown = /^\/entries\/([0-9a-f]{32})\/markdown$/.exec(route_ ?? '');
    if (asMarkdown !== null) {
      const row = entries.get(asMarkdown[1] ?? '');
      if (row === undefined || row.purgedAt !== null) return notFound();
      if (method === 'GET') return ok({ markdown: plainMarkdown(row.bodyState) });
      if (method === 'PUT') {
        const edit = body as { markdown: string; title?: string; tags?: string[]; startsSession?: boolean; fields?: FieldValuesPatch };
        const changed = edit.markdown.replace(/\n+$/, '') !== plainMarkdown(row.bodyState).replace(/\n+$/, '');
        const retitled = edit.title !== undefined && edit.title !== row.title;
        const retagged = edit.tags !== undefined && JSON.stringify(edit.tags) !== JSON.stringify(row.tags);
        const refielded = edit.fields !== undefined && Object.keys(edit.fields).length > 0;
        if (!changed && !retitled && !retagged && !refielded) return ok(withTodo(detail(row), row, fieldDefs));
        if (edit.startsSession === true && changed && writing.keepVersions) keepVersion(row, 'markdown');
        if (changed) row.bodyState = withValues(plainBody(edit.markdown), fieldValuesIn(fromBase64(row.bodyState)));
        if (refielded) row.bodyState = withValues(row.bodyState, edit.fields!);
        if (retitled) row.title = edit.title!;
        if (retagged) row.tags = edit.tags!;
        row.updatedAt = now();
        return ok(withTodo(detail(row), row, fieldDefs));
      }
    }
    if (route_ === '/markdown/document' && method === 'POST') {
      const { markdown: source, frontMatter: split } = body as { markdown: string; frontMatter?: boolean };
      const head = split === true ? /^---\n([\s\S]*?)\n---\n\n?/.exec(source.replace(/\r\n?/g, '\n')) : null;
      const markdown = head === null ? source : source.replace(/\r\n?/g, '\n').slice(head[0].length);
      const text = markdown.replace(/\n+$/, '');
      return ok({
        ...(split === true ? { frontMatter: head?.[1] ?? null } : {}),
        content: (text === '' ? [] : text.split(/\n{2,}/)).map((words) => {
          const block = /^\$\$\n?([\s\S]*?)\n?\$\$$/.exec(words);
          if (block !== null) return { type: 'mathBlock', attrs: { tex: block[1] } };
          const inline = /^\$(?=\S)([^$\n]*\S)\$$/.exec(words);
          if (inline !== null) return { type: 'paragraph', content: [{ type: 'mathInline', attrs: { tex: inline[1] } }] };
          return { type: 'paragraph', content: [{ type: 'text', text: words }] };
        }),
      });
    }

    const restore = /^\/entries\/([0-9a-f]+)\/restore$/.exec(route_ ?? '');
    if (restore !== null && method === 'POST') {
      const row = entries.get(restore[1] ?? '');
      if (row === undefined || row.purgedAt !== null) return notFound();
      row.deletedAt = null;
      row.trashedWith = null;
      row.updatedAt = now();
      if (row.notebookId === null || notebooks.get(row.notebookId)?.deletedAt !== null) {
        row.notebookId = ensureUncategorised();
      }
      return ok({});
    }

    const one = /^\/entries\/([0-9a-f]+)$/.exec(route_ ?? '');
    if (one !== null) {
      const row = entries.get(one[1] ?? '');
      if (row === undefined || row.purgedAt !== null) return notFound();
      if (method === 'GET') {
        const byTag = new Map<string, { blobId: string; name: string | null }[]>();
        for (const id of new Set(blobIdsIn(row.bodyState))) {
          const file = stored.get(id);
          for (const tag of file?.details?.tags ?? []) byTag.set(tag, [...(byTag.get(tag) ?? []), { blobId: id, name: file?.name ?? null }]);
        }
        return ok({ ...detail(row), fileTags: [...byTag.entries()].map(([tag, files]) => ({ tag, files })) });
      }
      if (method === 'PATCH') {
        const changesText =
          (patch?.title !== undefined && patch.title !== row.title) ||
          (patch?.bodyState !== undefined && patch.bodyState !== row.bodyState);
        if (patch?.startsSession === true && writing.keepVersions && changesText && plainMarkdown(row.bodyState) !== '') {
          keepVersion(row, 'session');
        }
        if (patch?.title !== undefined) row.title = patch.title;
        if (patch?.tags !== undefined) row.tags = patch.tags;
        if (patch?.bodyState !== undefined) row.bodyState = patch.bodyState;
        if (patch?.fields !== undefined) row.bodyState = withValues(row.bodyState, patch.fields);
        row.updatedAt = now();
        return ok(withTodo(detail(row), row, fieldDefs));
      }
      if (method === 'DELETE') {
        const permanent = params.get('permanent') === 'true';
        if (!permanent && row.deletedAt !== null) return notFound();
        row.deletedAt ??= now();
        row.updatedAt = now();
        if (permanent) {
          row.purgedAt = now();
          row.title = '';
          row.bodyState = '';
          row.tags = [];
          versions.delete(row.docId);
        }
        return ok({});
      }
    }

    if (route_ === '/vault/verify' && method === 'POST') {
      const problems = options.verifyProblems ?? [];
      return ok({
        healthy: problems.length === 0,
        checked: {
          pages: 40,
          entries: entries.size,
          tags: [...entries.values()].reduce((n, row) => n + row.tags.length, 0),
          notebooks: 2,
          fields: 0,
          attachments: 1,
          chunks: 3,
        },
        problems,
      });
    }

    if (route_ === '/vault/compact' && method === 'POST') {
      if (usage.fraction > 0.31) {
        return {
          status: 409,
          body: { error: { code: 'COMPACT_NO_HEADROOM', message: 'too full to compact' } },
        };
      }
      const reclaimedBytes = usage.reclaimableBytes;
      if (reclaimedBytes > 0) tidiedForRotation = true;
      usage = {
        ...usage,
        usedBytes: Math.max(0, usage.usedBytes - reclaimedBytes),
        headroomBytes: usage.headroomBytes + reclaimedBytes,
        reclaimableBytes: 0,
      };
      return ok({
        beforeBytes: usage.usedBytes + reclaimedBytes,
        afterBytes: usage.usedBytes,
        reclaimedBytes,
        usage,
      });
    }

    if (route_ === '/trash/empty' && method === 'POST') {
      const limit = (body as { limit?: number } | undefined)?.limit ?? Number.MAX_SAFE_INTEGER;
      let destroyed = 0;
      for (const row of entries.values()) {
        if (row.deletedAt === null || row.purgedAt !== null) continue;
        if (destroyed >= limit) break;
        row.purgedAt = now();
        row.title = '';
        row.bodyState = '';
        row.tags = [];
        destroyed += 1;
      }
      const left = [...entries.values()].some((row) => row.deletedAt !== null && row.purgedAt === null);
      const books = left ? [] : [...notebooks.values()].filter((n) => n.deletedAt !== null);
      for (const book of books) notebooks.delete(book.docId);
      return ok({ entries: destroyed, notebooks: books.length, done: !left } satisfies EmptyTrashResponse);
    }

    if (route_ === '/spelling' && method === 'GET') return ok({ words: spellingWords });
    if (route_ === '/spelling' && method === 'PATCH') {
      const change = body as { add?: string[]; remove?: string[] };
      const removed = new Set((change.remove ?? []).map((w) => w.toLocaleLowerCase()));
      spellingWords = [...new Set([...spellingWords.filter((w) => !removed.has(w)), ...(change.add ?? []).map((w) => w.toLocaleLowerCase())])].sort();
      return ok({ words: spellingWords });
    }
    if (route_ === '/settings' && method === 'GET') {
      return ok({
        attachmentMetadataPolicy: metadataPolicy,
        imageOptimisation,
        webPictures,
        guidance,
        autoLock,
        writing,
        view,
        shortcuts: resolveShortcuts(shortcuts),
        trash: trashSettings,
        documentExport,
        backup: backupState(),
        recoveryWordsDue: !guidance.recoveryWordsOffered && !recoveryMade,
      } satisfies SettingsResponse);
    }

    if (route_ === '/settings' && method === 'PATCH') {
      const patch = body as {
        attachmentMetadataPolicy?: AttachmentMetadataPolicy;
        imageOptimisation?: Partial<ImageOptimisation>;
        webPictures?: Partial<WebPictures>;
        guidance?: Partial<SecurityGuidance>;
        autoLock?: Partial<AutoLock>;
        writing?: Partial<Writing>;
        trash?: Partial<TrashSettings>;
    documentExport?: Partial<DocumentExportSettings>;
        backup?: Partial<BackupSettings>;
        view?: Partial<View>;
        shortcuts?: Record<string, string | null>;
      };
      if (
        patch?.attachmentMetadataPolicy === undefined &&
        patch?.imageOptimisation === undefined &&
        patch?.webPictures === undefined &&
        patch?.guidance === undefined &&
        patch?.autoLock === undefined &&
        patch?.writing === undefined &&
        patch?.view === undefined &&
        patch?.shortcuts === undefined &&
        patch?.trash === undefined &&
        patch?.documentExport === undefined &&
        patch?.backup === undefined
      ) {
        return {
          status: 400,
          body: { error: { code: 'BAD_REQUEST', message: 'nothing to change' } },
        };
      }
      if (patch.shortcuts !== undefined) {
        const next = { ...shortcuts };
        for (const [action, key] of Object.entries(patch.shortcuts)) {
          if (key === null) delete next[action];
          else next[action] = key;
        }
        if (shortcutProblem(resolveShortcuts(next)) !== null) {
          return {
            status: 400,
            body: { error: { code: 'INVALID_REQUEST', message: 'that key cannot be bound' } },
          };
        }
        shortcuts = next;
      }
      if (patch.attachmentMetadataPolicy !== undefined) {
        metadataPolicy = patch.attachmentMetadataPolicy;
      }
      if (patch.imageOptimisation !== undefined) {
        const given = Object.fromEntries(
          Object.entries(patch.imageOptimisation).filter(([, value]) => value !== undefined),
        );
        imageOptimisation = { ...imageOptimisation, ...given };
      }
      if (patch.webPictures !== undefined) {
        const given = Object.fromEntries(
          Object.entries(patch.webPictures).filter(([, value]) => value !== undefined),
        );
        webPictures = { ...webPictures, ...given };
      }
      if (patch.guidance !== undefined) {
        const given = Object.fromEntries(
          Object.entries(patch.guidance).filter(([, value]) => value !== undefined),
        );
        guidance = { ...guidance, ...given };
      }
      if (patch.autoLock !== undefined) {
        const given = Object.fromEntries(
          Object.entries(patch.autoLock).filter(([, value]) => value !== undefined),
        );
        autoLock = { ...autoLock, ...given };
      }
      if (patch.writing !== undefined) {
        const given = Object.fromEntries(
          Object.entries(patch.writing).filter(([, value]) => value !== undefined),
        );
        writing = { ...writing, ...given };
      }
      if (patch.view !== undefined) {
        const given = Object.fromEntries(
          Object.entries(patch.view).filter(([, value]) => value !== undefined),
        );
        view = { ...view, ...given };
      }
      if (patch.trash !== undefined) {
        const given = Object.fromEntries(
          Object.entries(patch.trash).filter(([, value]) => value !== undefined),
        );
        trashSettings = { ...trashSettings, ...given };
      }
      if (typeof patch.documentExport?.ask === 'boolean') documentExport = { ask: patch.documentExport.ask };
      if (patch.backup !== undefined) {
        backupSettings = {
          reminderDays: patch.backup.reminderDays === undefined ? backupSettings.reminderDays : patch.backup.reminderDays,
          lastAt: patch.backup.lastAt === undefined ? backupSettings.lastAt : patch.backup.lastAt,
        };
      }
      return ok({
        attachmentMetadataPolicy: metadataPolicy,
        imageOptimisation,
        webPictures,
        guidance,
        autoLock,
        writing,
        view,
        shortcuts: resolveShortcuts(shortcuts),
        trash: trashSettings,
        documentExport,
        backup: backupState(),
        recoveryWordsDue: !guidance.recoveryWordsOffered && !recoveryMade,
      } satisfies SettingsResponse);
    }

    const showing = /^\/attachments\/([0-9a-f]{32})\/entries$/.exec(route_ ?? '');
    if (showing !== null && method === 'GET') {
      const id = showing[1]!;
      if (!stored.has(id)) return { status: 404, body: { error: { code: 'NOT_FOUND', message: '' } } };
      return ok({
        entries: [...entries.values()]
          .filter((row) => row.purgedAt === null && blobIdsIn(row.bodyState).includes(id))
          .map((row) => ({ docId: row.docId, title: row.title, trashed: row.deletedAt !== null })),
      } satisfies AttachmentEntriesResponse);
    }

    if (route_ === '/attachments' && method === 'GET') {
      const listed = [...stored.values()].sort(
        (a, b) => b.byteLength - a.byteLength || b.createdAt - a.createdAt,
      );
      const gaps = new Map<string, { docId: string; title: string }[]>();
      for (const row of entries.values()) {
        for (const id of blobIdsIn(row.bodyState)) {
          if (blobs.has(id)) continue;
          const shown = gaps.get(id) ?? [];
          shown.push({ docId: row.docId, title: row.title });
          gaps.set(id, shown);
        }
      }

      return ok({
        attachments: listed,
        missing: [...gaps].map(([blobId, shown]) => ({ blobId, entries: shown })),
        totalBytes: listed.reduce((sum, a) => sum + a.byteLength, 0),
      } satisfies StoredAttachmentsResponse);
    }

    if (route_ === '/vault/import/identify' && method === 'POST') {
      const asked = body as { source?: string; app?: string } | undefined;
      const source = asked?.source ?? '';
      const app = asked?.app ?? 'wrenmi';
      if (source.endsWith('.zip')) {
        return ok({ kind: app === 'dayone' ? 'dayone' : 'json', needsPassword: false, app, accepted: true });
      }
      return ok({ kind: 'archive', needsPassword: true, app: 'wrenmi', accepted: app === 'wrenmi' });
    }

    if (route_ === '/vault/destroy' && method === 'POST') {
      const asked = body as {
        password: string;
        phrase: string;
        acknowledged: boolean;
        newPassword?: string;
        erase?: true;
      };
      if (asked.erase === true && asked.newPassword !== undefined) {
        return { status: 400, body: { error: { code: 'INVALID_REQUEST', message: 'an erased journal has no password to change' } } };
      }
      if (asked.phrase !== phraseFor(asked.erase === true)) {
        return {
          status: 400,
          body: { error: { code: 'INVALID_REQUEST', message: 'the phrase does not match' } },
        };
      }
      if (options.destroyRefuses === true || asked.password === '' || asked.acknowledged !== true) {
        return {
          status: 401,
          body: { error: { code: 'INVALID_CREDENTIALS', message: 'did not open' } },
        };
      }
      unlocked = false;
      entries.clear();
      stored.clear();
      blobs.clear();
      return ok({
        passwordChanged: asked.newPassword !== undefined,
        erased: asked.erase === true,
        keysKept: 0,
      } satisfies DestroyVaultResponse);
    }

    if (route_ === '/attachments/replace' && method === 'POST') {
      const asked = body as { blobId: string; data: string; mediaType: string; storedAs?: StoredAs; metadataPolicy?: 'keep' | 'remove' };
      const policy = asked.metadataPolicy ?? (metadataPolicy === 'remove' ? 'remove' : 'keep');
      const fresh = `${'d'.repeat(24)}${String(blobs.size).padStart(8, '0')}`.slice(0, 32);
      blobs.set(fresh, { mediaType: asked.mediaType, data: asked.data });
      const was = stored.get(asked.blobId);
      if (was !== undefined) {
        stored.delete(asked.blobId);
        stored.set(fresh, {
          ...was,
          blobId: fresh,
          mediaType: asked.mediaType,
          byteLength: asked.data.length,
          storedAs: asked.storedAs ?? 'unknown',
          metadata: 'clean',
        });
      }

      let entriesChanged = 0;
      for (const row of entries.values()) {
        if (!blobIdsIn(row.bodyState).includes(asked.blobId)) continue;
        row.bodyState = repointInState(row.bodyState, asked.blobId, fresh);
        entriesChanged += 1;
      }
      if (blobs.has(asked.blobId) && asked.blobId !== fresh) blobs.delete(asked.blobId);

      return ok({
        was: asked.blobId,
        now: fresh,
        beforeBytes: was?.byteLength ?? 0,
        afterBytes: asked.data.length,
        entriesChanged,
        metadata: { policy, scrubbed: false, recognised: false, removedBytes: 0 },
      } satisfies ReplaceAttachmentResponse);
    }

    if (route_ === '/attachments/scrub' && method === 'POST') {
      const asked = body as { blobIds: string[] };
      const files: ScrubAttachmentsResponse['files'] = [];
      let removedBytes = 0;
      let entriesChanged = 0;
      for (const id of asked.blobIds) {
        const held = stored.get(id);
        if (held === undefined) {
          files.push({ was: id, now: id, removedBytes: 0, entriesChanged: 0, outcome: 'failed' });
          continue;
        }
        if (!SCRUBBED_HERE.test(held.mediaType)) {
          stored.set(id, { ...held, metadata: 'unsupported' });
          files.push({ was: id, now: id, removedBytes: 0, entriesChanged: 0, outcome: 'unrecognised' });
          continue;
        }
        if (held.byteLength < 1_000_000 || held.metadata === 'clean') {
          stored.set(id, { ...held, metadata: 'clean' });
          files.push({ was: id, now: id, removedBytes: 0, entriesChanged: 0, outcome: 'nothing-to-remove' });
          continue;
        }
        const now = nextId();
        stored.delete(id);
        stored.set(now, { ...held, blobId: now, byteLength: held.byteLength - 64, metadata: 'clean' });
        files.push({ was: id, now, removedBytes: 64, entriesChanged: held.references, outcome: 'scrubbed' });
        removedBytes += 64;
        entriesChanged += held.references;
      }
      return ok({ files, removedBytes, entriesChanged } satisfies ScrubAttachmentsResponse);
    }

    if (route_ === '/attachments/delete' && method === 'POST') {
      const asked = body as { blobIds: string[] };
      const deleted: string[] = [];
      const stillReferenced: string[] = [];
      let freedBytes = 0;
      let entriesChanged = 0;
      for (const id of asked.blobIds) {
        const held = stored.get(id);
        if (held === undefined) continue;
        entriesChanged += held.references;
        stored.delete(id);
        blobs.delete(id);
        deleted.push(id);
        freedBytes += held.byteLength;
      }
      return ok({
        deleted,
        stillReferenced,
        freedBytes,
        entriesChanged,
      } satisfies DeleteAttachmentsResponse);
    }

    if (route_ === '/attachments' && method === 'POST') {
      const made = body as {
        mediaType: string;
        data: string;
        metadataPolicy?: 'keep' | 'remove';
        storedAs?: StoredAs;
        name?: string;
        source?: { kind: 'web'; address: string };
      };
      const blobId = nextId();
      blobs.set(blobId, { mediaType: made.mediaType, data: made.data });
      stored.set(blobId, {
        blobId,
        mediaType: made.mediaType,
        byteLength: made.data.length,
        createdAt: 1_756_000_000_000,
        storedAs: made.storedAs ?? 'unknown',
        metadata: SCRUBBED_HERE.test(made.mediaType)
          ? (made.metadataPolicy ?? metadataPolicy) === 'remove'
            ? 'clean'
            : 'present'
          : 'unsupported',
        name: made.name === undefined || made.name.trim() === '' ? null : made.name.trim().slice(0, 255),
        details: { description: null, tags: [], source: made.source === undefined ? null : { kind: 'web', address: made.source.address, savedAt: 1_756_000_000_000 } },
        references: 0,
      });
      const policy: 'keep' | 'remove' =
        made.metadataPolicy ?? (metadataPolicy === 'remove' ? 'remove' : 'keep');
      const recognised = SCRUBBED_HERE.test(made.mediaType);
      const removedBytes = policy === 'remove' && recognised ? 64 : 0;
      return ok({
        blobId,
        mediaType: made.mediaType,
        byteLength: made.data.length,
        metadata: { policy, scrubbed: removedBytes > 0, recognised, removedBytes },
      } satisfies CreateAttachmentResponse);
    }

    const metadata = /^\/attachments\/([0-9a-f]{32})\/metadata$/.exec(route_ ?? '');
    if (metadata !== null) {
      const id = metadata[1] ?? '';
      if (!blobs.has(id)) return notFound();
      const details = imageMetadata.get(id) ?? [];
      if (method === 'GET') return ok({ readable: true, details: [...details] });
      if (method === 'POST') {
        const asked = body as { id: string; value?: string; remove?: true };
        const at = details.findIndex((d) => d.id === asked.id);
        const answer = (outcome: ChangeImageMetadataResponse['outcome']) =>
          ok({ outcome, was: id, now: id, entriesChanged: 0, details: [...details] } satisfies ChangeImageMetadataResponse);
        if (at === -1) return answer('not-found');
        const was = details[at]!;
        if (asked.remove !== true && was.kind === 'fixed') return answer('not-editable');
        if (asked.remove !== true && was.kind === 'date' && !/^\d{4}-\d{2}-\d{2}/.test(asked.value ?? '')) return answer('invalid-value');
        const next =
          asked.remove === true
            ? details.filter((d) => d.id !== asked.id)
            : details.map((d) => (d.id === asked.id ? { ...d, value: asked.value ?? '', edit: asked.value ?? '' } : d));
        const now = nextId();
        blobs.set(now, blobs.get(id)!);
        blobs.delete(id);
        imageMetadata.delete(id);
        imageMetadata.set(now, next);
        const listed = stored.get(id);
        if (listed !== undefined) {
          stored.delete(id);
          stored.set(now, { ...listed, blobId: now, metadata: next.length === 0 ? 'clean' : 'present' });
        }
        let entriesChanged = 0;
        for (const row of entries.values()) {
          if (!blobIdsIn(row.bodyState).includes(id)) continue;
          row.bodyState = repointInState(row.bodyState, id, now);
          entriesChanged += 1;
        }
        return ok({ outcome: 'changed', was: id, now, entriesChanged, details: next } satisfies ChangeImageMetadataResponse);
      }
    }

    const about = /^\/attachments\/([0-9a-f]{32})\/about$/.exec(route_ ?? '');
    if (about !== null && method === 'GET') {
      const held = blobs.get(about[1] ?? '');
      if (held === undefined) return notFound();
      const listed = stored.get(about[1] ?? '');
      return ok({
        blobId: about[1] ?? '',
        mediaType: held.mediaType,
        byteLength: listed?.byteLength ?? held.data.length,
        ...(listed === undefined ? {} : { createdAt: listed.createdAt }),
        name: listed?.name ?? null,
        details: listed?.details ?? { description: null, tags: [], source: null },
      } satisfies AttachmentAbout);
    }

    if (route_ === '/attachments/repack' && method === 'POST') {
      const limit = (body as { limit: number }).limit;
      const old = [...stored.values()].filter((a) => (a.repackSavesBytes ?? 0) > 0);
      for (const a of old.slice(0, limit)) stored.set(a.blobId, { ...a, repackSavesBytes: 0 });
      const repacked = Math.min(limit, old.length);
      return ok({ repacked, remaining: old.length - repacked, failed: 0 });
    }

    const describing = /^\/attachments\/([0-9a-f]{32})\/details$/.exec(route_ ?? '');
    if (describing !== null && method === 'PUT') {
      const listed = stored.get(describing[1] ?? '');
      if (listed === undefined) return notFound();
      const asked = body as { description?: string | null; tags?: string[] };
      const was = listed.details ?? { description: null, tags: [], source: null };
      const details = {
        description: asked.description === undefined ? was.description : asked.description === null || asked.description.trim() === '' ? null : asked.description.trim(),
        tags: asked.tags === undefined ? was.tags : [...new Set(asked.tags.map((t) => t.trim()).filter((t) => t !== ''))],
        source: was.source,
      };
      stored.set(listed.blobId, { ...listed, details });
      return ok(details);
    }

    const naming = /^\/attachments\/([0-9a-f]{32})\/name$/.exec(route_ ?? '');
    if (naming !== null && method === 'PUT') {
      const listed = stored.get(naming[1] ?? '');
      if (listed === undefined) return notFound();
      const asked = (body as { name: string | null }).name;
      const name = asked === null || asked.trim() === '' ? null : asked.trim().slice(0, 255);
      stored.set(listed.blobId, { ...listed, name });
      return ok({ name } satisfies RenameAttachmentResponse);
    }

    const blob = /^\/attachments\/([0-9a-f]+)$/.exec(route_ ?? '');
    if (blob !== null && method === 'GET') {
      const held = blobs.get(blob[1] ?? '');
      if (held === undefined) return notFound();
      return ok({
        blobId: blob[1] ?? '',
        mediaType: held.mediaType,
        data: held.data,
        byteLength: held.data.length,
        storedAs: stored.get(blob[1] ?? '')?.storedAs ?? 'unknown',
      } satisfies AttachmentResponse);
    }

    return notFound();
  };

  return {
    calls,
    setUsage: (patch) => {
      usage = { ...usage, ...patch };
    },
    countOf: (method, pathIncludes) =>
      calls.filter((c) => c.method === method && c.path.includes(pathIncludes)).length,
    bodyOf: (method, pathIncludes) =>
      calls.filter((c) => c.method === method && c.path.includes(pathIncludes)).at(-1)?.body,
    seed: (row) => {
      const notebookId = 'notebookId' in row ? (row.notebookId ?? null) : ensureHome();

      entries.set(row.docId, {
        title: '',
        bodyState: '',
        tags: [],
        createdAt: now(),
        updatedAt: now(),
        trashedWith: null,
        deletedAt: null,
        purgedAt: null,
        ...row,
        notebookId,
      });
    },
    row: (docId) => entries.get(docId),
    reportProgress: (next) => {
      progress = { ...progress, running: true, ...next };
    },
    finishCreation: () => {
      progress = { running: false, phase: 'writing', fraction: 0, vaultsSealed: 0, vaultCount: 0 };
      releaseCreation?.();
      releaseCreation = undefined;
    },
    finishUnlock: () => {
      releaseUnlock?.();
      releaseUnlock = undefined;
    },
    failNext: (method, path, code = 'INTERNAL', status = 500) => {
      failOnce.set(`${method} ${path}`, { code, status });
    },
    request: (method, path, body) =>
      options.slowRequests === true
        ? new Promise((resolve) => {
            setTimeout(() => {
              resolve(answer(method, path, body));
            }, 40);
          })
        : answer(method, path, body),
  };

  function answer(method: string, path: string, body?: unknown): Promise<TransportReply> {
    {
      calls.push({ method, path, body });
      const failKey = `${method} ${path.split('?')[0] ?? ''}`;
      const failure = failOnce.get(failKey);
      if (failure !== undefined) {
        failOnce.delete(failKey);
        return Promise.resolve({
          status: failure.status,
          body: { error: { code: failure.code, message: 'failed' } },
        });
      }
      if (options.holdCreation === true && method === 'POST' && path.split('?')[0] === '/vault/create') {
        return new Promise((resolve) => {
          releaseCreation = () => resolve(route(method, path, body));
        });
      }
      if (options.holdUnlock === true && method === 'POST' && path.split('?')[0] === '/vault/unlock') {
        return new Promise((resolve) => {
          releaseUnlock = () => resolve(route(method, path, body));
        });
      }
      return Promise.resolve(route(method, path, body));
    }
  }
}
