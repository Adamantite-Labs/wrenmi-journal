import { randomFillSync } from 'node:crypto';
import { statfs } from 'node:fs/promises';
import { existsSync, accessSync, readdirSync, statSync, constants as fsConstants } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';

import {
  FieldError,
  NotebookTreeError,
  PinError,
  type DissolvedNotebook,
  type Entry,
  type Field,
  type FieldRepository,
  type LivePin,
} from '@wrenmi/db';

import { destroyEntry, purgeTrashedNotebook, type TrashContext } from './empty-trash.js';
import { NoSuchNotebookError, writeExport } from './export.js';
import { readEntryDocument } from './entry-document.js';
import { ArchiveDidNotOpenError, NotAnArchiveError } from './archive-decrypt.js';
import {
  NotAnExportError,
  combineSources,
  identifyImportSource,
  isMarkdownFile,
  markdownFilesSource,
  openImportSource,
  type ImportSource,
  type ImportSourceApp,
} from './import-source.js';
import { ImportOutOfBoundsError, WrongImportSourceError } from './import-rules.js';
import { connectDayOneJournal, reconnectDayOneLinks, waitingDayOneJournals } from './import-dayone-links.js';
import { ImportTooLargeError, commitImport, reviewImport, undoImport, type ImportContext } from './import.js';
import { LockedZipError, NotAZipError, WrongZipPassphraseError } from './zip-read.js';
import { DamagedJoplinDataError, UnsupportedJoplinEncryptionError, WrongJoplinPasswordError } from './import-joplin-crypto.js';
import {
  attachmentIdsIn,
  shownAttachmentIdsIn,
  entryChanges,
  compareTexts,
  textChange,
  versionLines,
  attachmentNamesIn,
  markdown,
  generateExportPassphrase,
  withoutAttachment,
  previewOf,
  type EntryPreview,
  documentFrom,
  documentWithText,
  encodeState,
  setText,
  withFieldValues,
  withIcon,
  textOf,
  utf8,
  type Argon2idFn,
  type RandomBytesFn,
  audioMediaTypeOf,
  documentMediaTypeOf,
  changeImageMetadata,
  readImageMetadata,
  isValidRecoveryPhrase,
  recoveryKeyFromWords,
  generateRecoveryKey,
  recoveryKeyToWords,
} from '@wrenmi/core';
import {
  CUSTOM_SIZES,
  FileTooLargeError,
  ReplaceInUseError,
  fileLimitFor,
  DEFAULT_PRESET_ID,
  SIZE_JITTER,
  SIZE_PRESETS,
  SLOT_COUNT,
  SUGGESTED_CONTAINER_NAMES,
  adviseContainerName,
  InsufficientSpaceError,
  RotationHeadroomError,
  capacityFor,
  regionForContainerSize,
} from '@wrenmi/container';
import {
  DateValue,
  ChangePasswordRequest,
  VerifyPasswordRequest,
  ReleaseBackupRequest,
  SecurityKeysResponse,
  UnlockProgressResponse,
  PresentKeyResponse,
  RecoveryWordsRequest,
  RecoveryWordsResponse,
  RecoveredPasswordRequest,
  AddSecurityKeyRequest,
  NameSecurityKeyRequest,
  PrepareSecurityKeyRequest,
  CheckSecurityKeyRequest,
  RemoveSecurityKeyRequest,
  SecurityKeyTouchOnlyRequest,
  RemoveSecurityKeyResponse,
  CreateAttachmentRequest,
  CreateContainerRequest,
  CreationDraftJournal,
  CreationDraftKeyRequest,
  CreateEntryRequest,
  SetAttachmentDetailsRequest,
  RepackAttachmentsRequest,
  type RepackAttachmentsResponse,
  type AttachmentDetails,
  CreateNotebookRequest,
  CreateFieldRequest,
  UpdateFieldRequest,
  OrderFieldsRequest,
  valueFitsType,
  type FieldDefinition,
  type FieldValuesPatch,
  type FieldUsageResponse,
  type FieldRolesResponse,
  type ListFieldsResponse,
  type ListPinsResponse,
  CreatePinGroupRequest,
  MovePinRequest,
  PinRequest,
  SetPinColourRequest,
  SetPinGroupIconRequest,
  SetIconRequest,
  SetTagIconRequest,
  type EntryIconResponse,
  UpdatePinGroupRequest,
  DeleteEntryQuery,
  TrashUsageQuery,
  ListEntriesQuery,
  BatchRequest,
  DeleteNotebookQuery,
  ListNotebooksQuery,
  ListNotebooksResponse,
  NotebookContentsResponse,
  PlaceEntryRequest,
  UpdateNotebookRequest,
  PlaceNotebookRequest,
  SearchQuery,
  attachmentKindOf,
  TagQuery,
  DeleteTagRequest,
  RenameTagRequest,
  SetTagColourRequest,
  type TagOverviewItem,
  type TagOverviewResponse,
  type TagUsageResponse,
  type DeleteTagResponse,
  type RenameTagResponse,
  DeleteAttachmentsRequest,
  phraseFor,
  DestroyVaultRequest,
  ExportRequest,
  ImportIdentifyRequest,
  type ImportIdentifyResponse,
  ImportPreviewRequest,
  ImportRequest,
  ImportReviewCloseRequest,
  type ImportReviewAttachmentResponse,
  type ExportLockResponse,
  type MissingAttachment,
  type ImportPreviewResponse,
  type ImportRunList,
  type UndoImportResponse,
  type EmptyTrashResponse,
  type DissolveNotebookResponse,
  type PurgeNotebookResponse,
  type ImportResponse,
  DestinationCheckRequest,
  type DestinationCheckResponse,
  KeptCopiesRequest,
  type KeptCopiesResponse,
  NameAdviceRequest,
  ReplaceAttachmentRequest,
  ScrubAttachmentsRequest,
  ChangeImageMetadataRequest,
  type ChangeImageMetadataResponse,
  type ImageMetadataResponse,
  RenameAttachmentRequest,
  ResizeRequest,
  RotateKeysRequest,
  UnlockRequest,
  UpdateEntryRequest,
  MarkdownEditRequest,
  ReadMarkdownRequest,
  SetEntryDatesRequest,
  type EntrySectionsResponse,
  UpdateSettingsRequest,
  type DeleteAttachmentsResponse,
  type DestroyVaultResponse,
  type ExportResponse,
  type ReplaceAttachmentResponse,
  type ScrubAttachmentsResponse,
  type EntryDetail,
  type EntryVersionDetail,
  type EntryVersionList,
  type EntryMarkdown,
  type ReadMarkdownResponse,
  type ForgetVersionsResponse,
  type TrashUsage,
  type VersionUsageByEntry,
  type VersionUsage,
  type EntrySummary,
  type StoredAttachmentsResponse,
  type AttachmentEntriesResponse,
  type AttachmentAbout,
  type RenameAttachmentResponse,
  type ImportWaitingResponse,
  ConnectWaitingRequest,
  type ConnectWaitingResponse,
  IMPORT_SOURCES,
  SpellingPatch,
  type SpellingWords,
} from '@wrenmi/api-contract';

import { applyMetadataPolicy, resolveMetadataPolicy } from './attachment-policy.js';
import { scrubAttachment } from './office-scrub.js';
import { fillMissingAttachment, rewriteAttachment } from './rewrite-attachment.js';
import { keptCopiesAt } from './kept-copies.js';
import { ApiFailure, Router, type RequestContext } from './router.js';
import { classify } from './failure.js';
import { diagnostics } from './diagnostics.js';
import { createContainerWithVaults, type CreationProgress } from './creation.js';
import type { VaultSessionManager } from './vault-session.js';
import { NEW_KEY_CONFIRMATION_MS } from './vault-session.js';

// Never in a URL.
export const SESSION_HEADER = 'x-wrenmi-session';

const fillRandom: RandomBytesFn = (n) => randomFillSync(new Uint8Array(n));

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function unhex(value: string): Uint8Array {
  if (!/^[0-9a-f]{32}$/.test(value)) {
    throw new ApiFailure(400, 'INVALID_REQUEST', 'malformed document id');
  }
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

function decodeBodyState(encoded: string): Uint8Array {
  const bytes = new Uint8Array(Buffer.from(encoded, 'base64'));
  try {
    documentFrom(bytes);
  } catch {
    throw new ApiFailure(400, 'INVALID_REQUEST', 'body state is not a valid document');
  }
  return bytes;
}

function detailOf(entry: Entry, roles?: TodoFields): EntryDetail {
  const { excerpt, thumbnail, icon, fields } = previewOf(entry.bodyState);
  return {
    docId: hex(entry.docId),
    title: entry.title,
    body: bodyText(entry.bodyState),
    excerpt,
    thumbnail,
    icon,
    ...(roles === undefined ? {} : { todo: todoOf(fields, roles) }),
    bodyState: b64(entry.bodyState),
    tags: [...entry.tags],
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    deletedAt: entry.deletedAt,
    notebookId: entry.notebookId === null ? null : hex(entry.notebookId),
  };
}

function bodyText(bodyState: Uint8Array): string {
  if (bodyState.length === 0) return '';
  try {
    return textOf(documentFrom(bodyState));
  } catch {
    return '';
  }
}

function parse<T>(schema: { safeParse(v: unknown): { success: boolean; data?: T } }, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success || result.data === undefined) {
    throw new ApiFailure(400, 'INVALID_REQUEST', 'request did not match the contract');
  }
  return result.data;
}

function refusable<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof NotebookTreeError) {
      throw new ApiFailure(409, 'NOTEBOOK_REFUSED', error.reason);
    }
    if (error instanceof FieldError) {
      throw new ApiFailure(409, 'FIELD_REFUSED', error.reason);
    }
    if (error instanceof PinError) {
      throw new ApiFailure(409, 'PIN_REFUSED', error.reason);
    }
    throw error;
  }
}

async function refusableAsync<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof FieldError) throw new ApiFailure(409, 'FIELD_REFUSED', error.reason);
    throw error;
  }
}

const fieldOf = (f: Field): FieldDefinition => ({
  fieldId: hex(f.fieldId),
  name: f.name,
  type: f.type,
  options: [...f.options],
  scope: f.scope.kind === 'all' ? { kind: 'all' } : { kind: 'notebooks', notebookIds: [...f.scope.notebookIds] },
  role: f.role ?? null,
  showName: f.showName === true,
  icon: f.icon ?? null,
  position: f.position,
  createdAt: f.createdAt,
  updatedAt: f.updatedAt,
});

function checkedFieldValues(fields: FieldRepository, patch: FieldValuesPatch): FieldValuesPatch {
  const byId = new Map(fields.list().map((f) => [hex(f.fieldId), f]));
  const out: FieldValuesPatch = {};
  for (const [fieldId, value] of Object.entries(patch)) {
    if (value === null) {
      out[fieldId] = null;
      continue;
    }
    const field = byId.get(fieldId);
    if (field === undefined) throw new ApiFailure(409, 'FIELD_REFUSED', 'no-such-field');
    if (!valueFitsType(field.type, value)) {
      throw new ApiFailure(400, 'INVALID_REQUEST', `not a value a ${field.type} field holds`);
    }
    out[fieldId] = typeof value === 'object' ? (JSON.parse(JSON.stringify(value)) as typeof value) : value;
  }
  return out;
}

interface TodoFields {
  readonly todo: string | null;
  readonly done: string | null;
  readonly due: string | null;
}

function todoFieldsOf(fields: readonly Field[]): TodoFields {
  const of = (role: 'todo' | 'done' | 'due') => {
    const field = fields.find((f) => f.role === role);
    return field === undefined ? null : hex(field.fieldId);
  };
  return { todo: of('todo'), done: of('done'), due: of('due') };
}

function todoOf(values: Readonly<Record<string, unknown>> | undefined, roles: TodoFields): EntrySummary['todo'] {
  if (values === undefined || roles.todo === null || values[roles.todo] !== true) return null;
  const due = roles.due === null ? undefined : values[roles.due];
  return {
    done: roles.done !== null && values[roles.done] === true,
    due: typeof due === 'string' && DateValue.safeParse(due).success ? due : null,
  };
}

const summary = (
  e: {
    docId: Uint8Array;
    title: string;
    tags: readonly string[];
    createdAt: number;
    updatedAt: number;
    notebookId: Uint8Array | null;
  },
  preview: EntryPreview | undefined,
  roles: TodoFields,
): EntrySummary => ({
  docId: hex(e.docId),
  notebookId: e.notebookId === null ? null : hex(e.notebookId),
  title: e.title,
  excerpt: preview?.excerpt ?? '',
  thumbnail: preview?.thumbnail ?? null,
  icon: preview?.icon ?? null,
  createdAt: e.createdAt,
  updatedAt: e.updatedAt,
  tags: [...e.tags],
  todo: todoOf(preview?.fields, roles),
});

function rescopeFields(fields: FieldRepository, removed: Uint8Array, moved: DissolvedNotebook): void {
  const gone = hex(removed);
  for (const field of fields.list()) {
    if (field.scope.kind !== 'notebooks' || !field.scope.notebookIds.includes(gone)) continue;
    const ids = new Set(field.scope.notebookIds.filter((id) => id !== gone));
    for (const child of moved.notebooks) ids.add(hex(child));
    if (moved.entriesTo !== null) ids.add(hex(moved.entriesTo));
    if (ids.size === 0) continue;
    fields.update(field.fieldId, { scope: { kind: 'notebooks', notebookIds: [...ids].slice(0, 200) } });
  }
}

export const READ_ONLY_ROUTES: ReadonlySet<string> = new Set([
  'POST /vault/unlock',
  'POST /vault/lock',
  'POST /vault/verify',
  'POST /vault/verify-password',
  'POST /vault/export',
  'POST /vault/export/lock-passphrase',
  'POST /vault/destination-check',
  'POST /vault/kept-copies',
  'POST /vault/name-advice',
  'POST /markdown/document',
  'POST /vault/backup/hold',
  'POST /vault/backup/release',
  'POST /keys/ask-again',
]);

export const BACKUP_HOLD_ROUTES: ReadonlySet<string> = new Set(['POST /vault/backup/release', 'POST /vault/lock']);

export function buildRoutes(sessions: VaultSessionManager): Router {
  const router = new Router()
    .onSettled(() => void sessions.afterRequest())
    .onUnexpected((pattern, error) => {
      if (pattern.startsWith('POST /vault/unlock')) return undefined;
      const answer = error instanceof ApiFailure ? undefined : classify(error);
      diagnostics.record(pattern, error, answer);
      return answer;
    });

  const add = router.add.bind(router);
  router.add = (method, pattern, handler) =>
    add(method, pattern, (ctx) => {
      const asked = `${method.toUpperCase()} ${pattern}`;
      if (sessions.isReadOnly && method.toUpperCase() !== 'GET' && !READ_ONLY_ROUTES.has(asked)) {
        throw new ApiFailure(409, 'READ_ONLY', 'this journal is open read-only');
      }
      if (sessions.isHoldingForBackup && method.toUpperCase() !== 'GET' && !BACKUP_HOLD_ROUTES.has(asked)) {
        throw new ApiFailure(409, 'BACKUP_RUNNING', 'a backup is being made');
      }
      return handler(ctx);
    });

  const trashOf = (handle: string | undefined): TrashContext => ({
    entries: sessions.require(handle),
    notebooks: sessions.requireNotebooks(handle),
    blobs: sessions.requireBlobs(handle),
  });

  let creating: CreationProgress | undefined;

  const sessionOf = (ctx: RequestContext): string | undefined => ctx.headers[SESSION_HEADER];

  const readOnlyFields = () =>
    sessions.isReadOnly
      ? {
          readOnly: true as const,
          ...(sessions.appVersion === undefined ? {} : { thisVersion: sessions.appVersion }),
          ...(sessions.writableFrom === undefined || sessions.writableFrom === sessions.appVersion
            ? {}
            : { needsVersion: sessions.writableFrom }),
        }
      : {};

  router.add('GET', '/vault/status', () => ({
    status: 200,
    body: { status: sessions.isUnlocked ? 'unlocked' : 'locked', ...readOnlyFields() },
  }));

  router.add('GET', '/diagnostics', () => ({
    status: 200,
    body: {
      text: diagnostics.text({
        'Wrenmi Journal': process.env['WRENMI_VERSION'] ?? 'development',
        Electron: process.versions['electron'] ?? 'none',
        Node: process.versions.node,
        System: `${process.platform} ${process.arch}`,
      }),
      failures: diagnostics.size,
    },
  }));

  router.add('POST', '/vault/unlock', async (ctx) => {
    const request = parse(UnlockRequest, ctx.body);
    const password = utf8(request.password ?? '');
    let recoveryKey: Uint8Array | undefined;
    if (request.recoveryWords !== undefined) {
      if (!isValidRecoveryPhrase(request.recoveryWords)) throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'did not open');
      recoveryKey = recoveryKeyFromWords(request.recoveryWords);
    }
    try {
      const session = await sessions.unlock(request.path, password, request.keyPin, recoveryKey, request.useKey === true);
      return {
        status: 200,
        body: { session, ...readOnlyFields(), ...(recoveryKey === undefined ? {} : { recovered: true as const }) },
      };
    } finally {
      recoveryKey?.fill(0);
      password.fill(0);
    }
  });

  router.add('GET', '/vault/creation-options', () => ({
    status: 200,
    body: {
      presets: SIZE_PRESETS.map((preset) => {
        const capacity = capacityFor(regionForContainerSize(preset.containerBytes));
        return {
          id: preset.id,
          displayName: preset.displayName,
          detail: preset.detail,
          containerBytes: preset.containerBytes,
          perVaultBytes: capacity.perVaultBytes,
          textEntries: capacity.textEntries,
          photographsOriginal: capacity.photographsOriginal,
          photographsDownscaled: capacity.photographsDownscaled,
        };
      }),
      defaultPresetId: DEFAULT_PRESET_ID,
      customSizes: CUSTOM_SIZES.map((containerBytes) => {
        const capacity = capacityFor(regionForContainerSize(containerBytes));
        return {
          containerBytes,
          perVaultBytes: capacity.perVaultBytes,
          textEntries: capacity.textEntries,
          photographsOriginal: capacity.photographsOriginal,
          photographsDownscaled: capacity.photographsDownscaled,
        };
      }),
      maxVaults: SLOT_COUNT,
      suggestedNames: [...SUGGESTED_CONTAINER_NAMES],
    },
  }));

  router.add('POST', '/vault/name-advice', (ctx) => {
    const request = parse(NameAdviceRequest, ctx.body);
    return { status: 200, body: adviseContainerName(request.name) };
  });

  // Answers from the folder alone and before any password, so it is the same for every journal in the file.
  router.add('POST', '/vault/kept-copies', async (ctx) => {
    const request = parse(KeptCopiesRequest, ctx.body);
    const body: KeptCopiesResponse = { keptBy: await keptCopiesAt(resolvePath(request.path)) };
    return { status: 200, body };
  });

  router.add('POST', '/vault/destination-check', async (ctx) => {
    const request = parse(DestinationCheckRequest, ctx.body);
    const kind = request.kind ?? 'container';
    const target = resolvePath(request.path);
    const folder = kind === 'folder' ? target : dirname(target);

    const needed =
      kind === 'container'
        ? Math.ceil(request.containerBytes * (1 + SIZE_JITTER))
        : request.containerBytes;

    const answer = (
      verdict: DestinationCheckResponse['verdict'],
      freeBytes: number | null,
    ): { status: 200; body: DestinationCheckResponse } => ({
      status: 200,
      body: { verdict, freeBytes, neededBytes: needed },
    });

    if (kind === 'folder') {
      let listed: string[];
      try {
        if (!statSync(target).isDirectory()) return answer('unwritable', null);
        listed = readdirSync(target);
      } catch {
        return answer('unwritable', null);
      }
      if (listed.length > 0) return answer('not-empty', null);
    } else if (existsSync(target)) {
      return answer('exists', null);
    }

    try {
      accessSync(folder, fsConstants.W_OK);
    } catch {
      return answer('unwritable', null);
    }

    let freeBytes: number | null;
    let fileLimit: number | null = null;
    try {
      const stats = await statfs(folder);
      fileLimit = fileLimitFor(stats.type, process.platform);
      freeBytes = Math.max(0, Number(stats.bavail) * Number(stats.bsize));
    } catch {
      freeBytes = null;
    }

    if (freeBytes !== null && freeBytes < needed) return answer('no-room', freeBytes);
    if (kind !== 'folder' && fileLimit !== null && needed > fileLimit) {
      return { status: 200, body: { verdict: 'too-large', freeBytes, neededBytes: needed, fileLimitBytes: fileLimit } };
    }
    return answer('ok', freeBytes);
  });

  router.add('POST', '/vault/create/draft', () => {
    if (sessions.isUnlocked) throw new ApiFailure(409, 'VAULT_UNLOCKED', 'lock the open vault before creating another');
    sessions.startCreationDraft();
    return { status: 204, body: null };
  });
  router.add('POST', '/vault/create/draft/key', async (ctx) => {
    const request = parse(CreationDraftKeyRequest, ctx.body);
    await sessions.prepareCreationKey(request.journal, request.keyPin);
    return { status: 204, body: null };
  });
  router.add('POST', '/vault/create/draft/key/remove', (ctx) => {
    sessions.removeCreationKey(parse(CreationDraftJournal, ctx.body).journal);
    return { status: 204, body: null };
  });
  router.add('POST', '/vault/create/draft/words', (ctx) => {
    const { journal } = parse(CreationDraftJournal, ctx.body);
    const recoveryKey = generateRecoveryKey(fillRandom);
    sessions.setCreationWords(journal, recoveryKey);
    const body: RecoveryWordsResponse = { words: recoveryKeyToWords(recoveryKey) };
    return { status: 200, body };
  });
  router.add('POST', '/vault/create/draft/words/remove', (ctx) => {
    sessions.removeCreationWords(parse(CreationDraftJournal, ctx.body).journal);
    return { status: 204, body: null };
  });
  router.add('POST', '/vault/create/draft/discard', () => {
    sessions.discardCreationDraft();
    return { status: 204, body: null };
  });

  router.add('POST', '/vault/create', async (ctx) => {
    const request = parse(CreateContainerRequest, ctx.body);
    if (sessions.isUnlocked) {
      throw new ApiFailure(409, 'VAULT_UNLOCKED', 'lock the open vault before creating another');
    }
    if (creating !== undefined) {
      throw new ApiFailure(409, 'VAULT_UNLOCKED', 'a container is already being created');
    }
    const leansOnKey = sharesPasswordByKey(request.passwords, request.withKey);
    if (leansOnKey === null) {
      throw new ApiFailure(400, 'INVALID_REQUEST', 'journals that share a password must differ by the security key');
    }
    const draft = sessions.creationDraft();
    const keys = request.passwords.map((_, i) => (request.withKey?.[i] === true ? draft?.keys[request.keyFrom?.[i] ?? i] : undefined));
    if (request.passwords.some((_, i) => request.withKey?.[i] === true && keys[i] === undefined)) {
      throw new ApiFailure(400, 'INVALID_REQUEST', 'a journal asks for a security key that was not set up');
    }
    const planned = request.passwords.map((_, i) => {
      const from = request.wordsFrom?.[i];
      return request.recoveryWords?.[i] === true && from !== undefined && from !== null ? draft?.words[from] : undefined;
    });
    if (request.passwords.some((_, i) => request.recoveryWords?.[i] === true && request.wordsFrom?.[i] != null && planned[i] === undefined)) {
      throw new ApiFailure(400, 'INVALID_REQUEST', 'a journal asks for recovery words that were not made');
    }
    const recoveryKeys = request.passwords.map((_, i) => {
      if (request.recoveryWords?.[i] !== true) return undefined;
      const fromPlan = planned[i];
      return fromPlan === undefined ? generateRecoveryKey(fillRandom) : new Uint8Array(fromPlan);
    });

    let summary;
    try {
      summary = await createContainerWithVaults({
        path: request.path,
        vaults: request.passwords.map((password, i) => {
          const key = keys[i];
          const name = request.keyNames?.[i] ?? undefined;
          return {
            password: utf8(password),
            ...(key === undefined ? {} : { key: { record: key.record, secret: key.secret, ...(name === undefined || name === null ? {} : { name }) } }),
            ...(recoveryKeys[i] === undefined ? {} : { recoveryKey: recoveryKeys[i] }),
          };
        }),
        ...(draft === undefined ? {} : { fileSalt: draft.salt }),
        ...(request.presetId === undefined ? {} : { presetId: request.presetId }),
        ...(request.containerBytes === undefined ? {} : { containerBytes: request.containerBytes }),
        argon2id: sessions.argon2id,
        deviceId: sessions.device.bytes,
        onProgress: (progress) => {
          creating = progress;
        },
      });
    } catch (error) {
      for (const key of recoveryKeys) key?.fill(0);
      if (error instanceof ApiFailure) throw error;
      throw classify(error, { writing: true }) ?? new ApiFailure(400, 'CREATE_FAILED', 'the container could not be created', { cause: error });
    } finally {
      creating = undefined;
    }

    sessions.discardCreationDraft();
    const words = recoveryKeys.map((key, i) => {
      if (key === undefined) return null;
      if (planned[i] !== undefined) {
        key.fill(0);
        return null;
      }
      const said = recoveryKeyToWords(key);
      key.fill(0);
      return said;
    });

    return {
      status: 201,
      body: {
        path: summary.path,
        perVaultBytes: summary.capacity.perVaultBytes,
        containerBytes: summary.capacity.containerBytes,
        textEntries: summary.capacity.textEntries,
        vaultCount: summary.vaultCount,
        ...(words.some((w) => w !== null) ? { recoveryWords: words } : {}),
      },
    };
  });

  
  router.add('GET', '/vault/create/progress', () => ({
    status: 200,
    body:
      creating === undefined
        ? { running: false, phase: 'writing', fraction: 0, vaultsSealed: 0, vaultCount: 0 }
        : { running: true, ...creating },
  }));

  router.add('POST', '/keys/check', async (ctx) => {
    const request = parse(CheckSecurityKeyRequest, ctx.body);
    await sessions.checkKey(request.keyPin);
    return { status: 204, body: null };
  });

  router.add('POST', '/keys/ask-again', async () => {
    sessions.askWindowsAgain();
    return { status: 204, body: null };
  });

  router.add('GET', '/keys/present', async () => {
    const body: PresentKeyResponse = { present: await sessions.presentKeyAnywhere(), several: await sessions.severalKeys() };
    return { status: 200, body };
  });

  router.add('GET', '/vault/usage', async (ctx) => {
    const report = await sessions.usage(sessionOf(ctx));
    return {
      status: 200,
      body: {
        usedBytes: report.usage.usedBytes,
        regionBytes: report.usage.regionBytes,
        headroomBytes: report.usage.headroomBytes,
        headroomTextEntries: report.headroomTextEntries,
        fraction: report.usage.fraction,
        warn: report.usage.warn,
        full: report.usage.full,
        maxAttachmentBytes: report.attachments.maxBytes,
        reclaimableBytes: report.usage.reclaimableBytes,
        current: report.current,
        nextSize: report.nextSize,
        sizeOptions: report.sizeOptions,
      },
    };
  });

  router.add('POST', '/vault/backup/hold', (ctx) => {
    sessions.holdForBackup(sessionOf(ctx));
    return { status: 204, body: null };
  });
  router.add('POST', '/vault/backup/release', (ctx) => {
    const request = parse(ReleaseBackupRequest, ctx.body);
    sessions.releaseBackup(sessionOf(ctx), request.copied, request.fingerprint);
    return { status: 204, body: null };
  });

  router.add('POST', '/vault/verify', async (ctx) => ({
    status: 200,
    body: await sessions.verify(sessionOf(ctx)),
  }));

  router.add('POST', '/vault/compact', async (ctx) => {
    const handle = sessionOf(ctx);
    const result = sessions.compact(handle);
    const report = await sessions.usage(handle);
    return {
      status: 200,
      body: {
        beforeBytes: result.beforeBytes,
        afterBytes: result.afterBytes,
        reclaimedBytes: result.reclaimedBytes,
        usage: {
          usedBytes: report.usage.usedBytes,
          regionBytes: report.usage.regionBytes,
          headroomBytes: report.usage.headroomBytes,
          headroomTextEntries: report.headroomTextEntries,
          fraction: report.usage.fraction,
          warn: report.usage.warn,
          full: report.usage.full,
          maxAttachmentBytes: report.attachments.maxBytes,
          reclaimableBytes: report.usage.reclaimableBytes,
          nextSize: report.nextSize,
        },
      },
    };
  });

  router.add('POST', '/vault/resize', async (ctx) => {
    const asked = parse(ResizeRequest, ctx.body);
    const handle = sessionOf(ctx);

    const password = utf8(asked.password);
    try {
      if (!(await sessions.verifyPassword(handle, password, asked.keyPin))) {
        throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'did not open');
      }
    } finally {
      password.fill(0);
    }

    let outcome;
    try {
      outcome = await sessions.resize(handle, asked.targetBytes);
    } catch (error) {
      if (error instanceof ApiFailure) throw error;
      if (error instanceof RangeError) {
        throw new ApiFailure(400, 'INVALID_REQUEST', 'that is not a size this container can grow to');
      }
      if (error instanceof FileTooLargeError) {
        throw new ApiFailure(
          413,
          'FILE_TOO_LARGE',
          `this drive cannot hold a file larger than ${String(error.limitBytes)} bytes and the grown ` +
            `container would be ${String(error.fileBytes)}`,
        );
      }
      if (error instanceof ReplaceInUseError) {
        throw new ApiFailure(
          409,
          'CONTAINER_IN_USE',
          'another program has the container open, and this drive’s format cannot replace an open file',
        );
      }
      if (error instanceof InsufficientSpaceError) {
        throw new ApiFailure(
          507,
          'INSUFFICIENT_SPACE',
          `this container needs ${String(error.requiredBytes)} bytes free and the disk has ` +
            `${String(error.availableBytes)}`,
        );
      }
      throw new ApiFailure(500, 'RESIZE_FAILED', 'the container could not be resized');
    }
    return { status: 200, body: outcome };
  });

  router.add('POST', '/vault/verify-password', async (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(VerifyPasswordRequest, ctx.body);
    const password = utf8(request.password);
    try {
      if (!(await sessions.verifyPassword(handle, password, request.keyPin, true, request.forNewKey === true ? NEW_KEY_CONFIRMATION_MS : undefined))) {
        throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'did not open');
      }
      return { status: 204, body: null };
    } finally {
      password.fill(0);
    }
  });

  router.add('POST', '/vault/recovery', async (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(RecoveryWordsRequest, ctx.body);
    const password = utf8(request.password);
    try {
      const body: RecoveryWordsResponse = { words: await sessions.makeRecoveryWords(handle, password, request.keyPin, request.fromDraft === true) };
      return { status: 200, body };
    } finally {
      password.fill(0);
    }
  });

  router.add('POST', '/vault/recovery/draft', (ctx) => {
    const body: RecoveryWordsResponse = { words: sessions.draftRecoveryWords(sessionOf(ctx)) };
    return { status: 200, body };
  });

  router.add('POST', '/vault/recovery/draft/discard', (ctx) => {
    sessions.discardRecoveryDraft(sessionOf(ctx));
    return { status: 204, body: null };
  });

  router.add('POST', '/vault/recovery/remove', async (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(RecoveryWordsRequest, ctx.body);
    const password = utf8(request.password);
    try {
      await sessions.removeRecoveryWords(handle, password, request.keyPin);
    } finally {
      password.fill(0);
    }
    const body: SecurityKeysResponse = {
      keys: sessions.listKeys(handle).map((k) => ({ id: k.wrap, addedAt: k.addedAt, touchOnly: k.touchOnly })),
      recoveryWords: false,
      present: await sessions.presentKey(handle),
    };
    return { status: 200, body };
  });

  router.add('POST', '/vault/recovery/password', async (ctx) => {
    const request = parse(RecoveredPasswordRequest, ctx.body);
    const newPassword = utf8(request.newPassword);
    try {
      await sessions.recoverPassword(sessionOf(ctx), newPassword);
      return { status: 204, body: null };
    } finally {
      newPassword.fill(0);
    }
  });

  router.add('GET', '/vault/unlock/progress', () => {
    const body: UnlockProgressResponse = sessions.keyStatus;
    return { status: 200, body };
  });

  const keyList = (
    handle: string | undefined,
    keys: readonly { readonly wrap: number; readonly addedAt: number; readonly touchOnly: boolean }[],
  ): SecurityKeysResponse['keys'] => {
    const names = sessions.keyNames(handle);
    return keys.map((k) => {
      const name = names[String(k.addedAt)];
      return { id: k.wrap, addedAt: k.addedAt, touchOnly: k.touchOnly, ...(name === undefined ? {} : { name }) };
    });
  };

  router.add('GET', '/vault/keys', async (ctx) => {
    const handle = sessionOf(ctx);
    const keys = sessions.listKeys(handle);
    const present = await sessions.presentKey(handle);
    const body: SecurityKeysResponse = { keys: keyList(handle, keys), recoveryWords: sessions.recoveryState(handle).exists, present, several: await sessions.severalKeys() };
    return { status: 200, body };
  });

  router.add('POST', '/vault/keys', async (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(AddSecurityKeyRequest, ctx.body);
    const password = utf8(request.password);
    try {
      const before = sessions.listKeys(handle).map((k) => k.addedAt);
      const keys = await sessions.addKey(handle, password, request.keyPin, request.thenAnother === true);
      const added = keys.find((k) => !before.includes(k.addedAt));
      if (added !== undefined && request.name !== undefined) sessions.nameKey(handle, added.wrap, request.name);
      const present = await sessions.presentKey(handle);
      const body: SecurityKeysResponse = { keys: keyList(handle, keys), recoveryWords: sessions.recoveryState(handle).exists, present, several: await sessions.severalKeys() };
      return { status: 200, body };
    } finally {
      password.fill(0);
    }
  });

  router.add('POST', '/vault/keys/name', async (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(NameSecurityKeyRequest, ctx.body);
    sessions.nameKey(handle, request.id, request.name);
    const body: SecurityKeysResponse = { keys: keyList(handle, sessions.listKeys(handle)), recoveryWords: sessions.recoveryState(handle).exists, present: await sessions.presentKey(handle), several: await sessions.severalKeys() };
    return { status: 200, body };
  });

  router.add('POST', '/vault/keys/prepare', async (ctx) => {
    const request = parse(PrepareSecurityKeyRequest, ctx.body);
    await sessions.prepareKey(sessionOf(ctx), request.keyPin);
    return { status: 204, body: null };
  });

  router.add('POST', '/vault/keys/touch-only', async (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(SecurityKeyTouchOnlyRequest, ctx.body);
    const password = utf8(request.password);
    try {
      const keys = await sessions.setKeyTouchOnly(handle, password, request.id, request.touchOnly, request.keyPin);
      const present = await sessions.presentKey(handle);
      const body: SecurityKeysResponse = {
        keys: keyList(handle, keys),
        recoveryWords: sessions.recoveryState(handle).exists,
        present,
      };
      return { status: 200, body };
    } finally {
      password.fill(0);
    }
  });

  router.add('POST', '/vault/keys/remove', async (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(RemoveSecurityKeyRequest, ctx.body);
    const password = utf8(request.password);
    try {
      const { keys, passwordAdded } = await sessions.removeKey(handle, password, request.id, request.keyPin);
      sessions.pruneKeyNames(handle);
      const present = await sessions.presentKey(handle);
      const body: RemoveSecurityKeyResponse = {
        keys: keyList(handle, keys),
        recoveryWords: sessions.recoveryState(handle).exists,
        present,
        passwordAdded,
      };
      return { status: 200, body };
    } finally {
      password.fill(0);
    }
  });

  router.add('POST', '/vault/password', async (ctx) => {
    const request = parse(ChangePasswordRequest, ctx.body);
    const currentPassword = utf8(request.currentPassword);
    const newPassword = utf8(request.newPassword);
    try {
      const changed = await sessions.changePassword(
        sessionOf(ctx),
        currentPassword,
        newPassword,
        request.keyPin,
      );
      if (!changed) throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'did not open');
      sessions.pruneKeyNames(sessionOf(ctx));
      return { status: 204, body: null };
    } finally {
      currentPassword.fill(0);
      newPassword.fill(0);
    }
  });

  router.add('POST', '/vault/rotate-key', async (ctx) => {
    const request = parse(RotateKeysRequest, ctx.body);
    const password = utf8(request.password);
    try {
      const outcome = await sessions.rotate(sessionOf(ctx), password, request.keyPin);
      if (!outcome.rotated) throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'did not open');
      return { status: 204, body: null };
    } catch (error) {
      if (error instanceof RotationHeadroomError) {
        throw new ApiFailure(
          409,
          'ROTATION_NO_HEADROOM',
          'this journal is too full for its keys to be replaced; nothing was changed',
        );
      }
      throw error;
    } finally {
      password.fill(0);
    }
  });

  function missingReferences(handle: string | undefined): MissingAttachment[] {
    const entries = sessions.require(handle);
    const blobs = sessions.requireBlobs(handle);
    const gaps = new Map<string, { docId: string; title: string }[]>();

    const PAGE = 200;
    for (const deleted of [false, true]) {
      for (let offset = 0; ; offset += PAGE) {
        const page = entries.list({ limit: PAGE, offset, deleted });
        for (const summary of page) {
          const full = entries.get(summary.docId);
          if (full === null) continue;
          for (const id of shownAttachmentIdsIn(full.bodyState)) {
            if (!/^(?:[0-9a-f]{2}){16}$/u.test(id)) continue;
            if (blobs.get(unhex(id)) !== null) continue;
            const shown = gaps.get(id) ?? [];
            shown.push({ docId: hex(full.docId), title: full.title });
            gaps.set(id, shown);
          }
        }
        if (page.length < PAGE) break;
      }
    }

    return [...gaps].map(([blobId, shown]) => ({ blobId, entries: shown }));
  }

  function importContextFor(handle: string | undefined): ImportContext {
    return {
      entries: sessions.require(handle),
      blobs: sessions.requireBlobs(handle),
      notebooks: sessions.requireNotebooks(handle),
      runs: sessions.requireImportRuns(handle),
      fields: sessions.requireFields(handle),
      pins: sessions.requirePins(handle),
      icons: sessions.requireIcons(handle),
      capacity: () => sessions.importCapacity(handle),
      nowMs: () => Date.now(),
    };
  }

  async function openSourceOrFail(
    request: { readonly app: ImportSourceApp; readonly source: string; readonly password?: string | undefined },
    argon2id: Argon2idFn,
    handle: string | undefined,
    notes?: readonly string[],
  ): Promise<ImportSource> {
    const password = utf8(request.password ?? '');
    const entries = sessions.require(handle);
    try {
      if (notes !== undefined) return await markdownFilesSource(notes, (source) => entries.importIdFor(source));
      return await openImportSource(request.source, {
        app: request.app,
        password,
        argon2id,
        idFor: (source) => entries.importIdFor(source),
      });
    } catch (error) {
      if (error instanceof WrongImportSourceError) {
        throw new ApiFailure(400, 'IMPORT_WRONG_SOURCE', error.message);
      }
      if (error instanceof ImportOutOfBoundsError) {
        throw new ApiFailure(400, 'IMPORT_OUT_OF_BOUNDS', error.message);
      }
      if (error instanceof LockedZipError) {
        throw new ApiFailure(400, 'IMPORT_SOURCE_LOCKED', error.message);
      }
      if (error instanceof WrongZipPassphraseError) {
        throw new ApiFailure(401, 'IMPORT_PASSPHRASE_WRONG', error.message);
      }
      if (error instanceof WrongJoplinPasswordError) {
        throw new ApiFailure(401, 'IMPORT_PASSPHRASE_WRONG', error.message);
      }
      if (error instanceof UnsupportedJoplinEncryptionError || error instanceof DamagedJoplinDataError) {
        throw new ApiFailure(400, 'NOT_AN_EXPORT', error.message);
      }
      if (error instanceof NotAnArchiveError || error instanceof NotAZipError) {
        throw new ApiFailure(400, 'NOT_AN_EXPORT', error.message);
      }
      if (error instanceof NotAnExportError) {
        throw new ApiFailure(400, 'NOT_AN_EXPORT', error.message);
      }
      if (error instanceof ArchiveDidNotOpenError) {
        throw new ApiFailure(401, 'ARCHIVE_DID_NOT_OPEN', error.message);
      }
      throw error;
    } finally {
      password.fill(0);
    }
  }

  router.add('POST', '/vault/import/identify', async (ctx) => {
    sessions.require(sessionOf(ctx));
    const request = parse(ImportIdentifyRequest, ctx.body);
    const body: ImportIdentifyResponse = await identifyImportSource(request.source, request.app);
    return { status: 200, body };
  });

  router.add('POST', '/vault/import/preview', async (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(ImportPreviewRequest, ctx.body);
    const context = importContextFor(handle);
    const paths = [request.source, ...(request.more ?? [])];
    if (paths.length > 1 && request.password !== undefined) {
      throw new ApiFailure(400, 'INVALID_REQUEST', 'files that need a password are imported one at a time');
    }
    const opened: ImportSource[] = [];
    if (request.app === 'markdown' && paths.length > 1 && paths.every(isMarkdownFile)) {
      opened.push(await openSourceOrFail(request, sessions.argon2id, handle, paths));
    } else {
      for (const path of paths) opened.push(await openSourceOrFail({ ...request, source: path }, sessions.argon2id, handle));
    }
    let source: ImportSource;
    try {
      source = combineSources(opened, IMPORT_SOURCES[request.app]);
    } catch (error) {
      if (error instanceof ImportOutOfBoundsError) throw new ApiFailure(400, 'IMPORT_OUT_OF_BOUNDS', error.message);
      throw error;
    }
    const review = await reviewImport(source, context);
    const reviewId = sessions.holdImportReview(handle, source);
    const body: ImportPreviewResponse = {
      reviewId,
      source: source.app ?? 'wrenmi',
      ...(source.leftOut === undefined ? {} : { leftOut: { ...source.leftOut } }),
      ...(source.joplinLeftOut === undefined ? {} : { joplinLeftOut: { ...source.joplinLeftOut } }),
      ...(source.unchecked === undefined ? {} : { unchecked: { ...source.unchecked } }),
      notebooks: review.notebooks.map((n) => ({ ...n })),
      fields: review.fields.map((f) => ({ ...f, options: [...f.options], match: f.match === null ? null : { ...f.match } })),
      tags: review.tags.map((t) => ({ ...t })),
      entries: review.entries.map((e) => ({ ...e, kept: { ...e.kept }, unsupported: { ...e.unsupported } })),
      attachments: review.attachments.map((a) => ({ ...a, entries: [...a.entries] })),
      room: { ...review.room },
    };
    return { status: 200, body };
  });

  router.add('GET', '/vault/import/review/:reviewId/attachments/:attachmentId', async (ctx) => {
    const source = sessions.importReview(sessionOf(ctx), ctx.params.reviewId ?? '');
    if (source === undefined) throw new ApiFailure(404, 'NOT_FOUND', 'that review is closed');
    const described = source.journal.attachments.find((a) => a.id === ctx.params.attachmentId);
    const bytes = described === undefined ? undefined : await source.read(described.path);
    if (described === undefined || bytes === undefined) {
      throw new ApiFailure(404, 'NOT_FOUND', 'no such picture in that file');
    }
    const body: ImportReviewAttachmentResponse = { mediaType: described.mediaType, data: b64(bytes) };
    return { status: 200, body };
  });

  router.add('POST', '/vault/import/review/close', (ctx) => {
    const request = parse(ImportReviewCloseRequest, ctx.body);
    sessions.closeImportReview(sessionOf(ctx), request.reviewId);
    return { status: 204, body: null };
  });

  router.add('POST', '/vault/import', async (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(ImportRequest, ctx.body);
    const context = importContextFor(handle);
    const source = sessions.importReview(handle, request.reviewId);
    if (source === undefined) {
      throw new ApiFailure(409, 'IMPORT_REVIEW_GONE', 'that review is closed; choose the file again');
    }
    try {
      const report = await refusableAsync(() =>
        commitImport(source, context, {
          entries: new Set(request.entries),
          notebooks: new Set(request.notebooks),
          attachments: new Set(request.attachments),
          replace: new Set(request.replace),
          copy: new Set(request.copy),
          ...(request.fields === undefined ? {} : { fields: new Map(Object.entries(request.fields)) }),
          ...(request.leaveOutTags === undefined ? {} : { leaveOutTags: new Set(request.leaveOutTags) }),
        }),
      );
      sessions.closeImportReview(handle, request.reviewId);
      const linksConnected =
        source.app === 'dayone' ? reconnectDayOneLinks(sessions.require(handle), sessions.requireNotebooks(handle)) : 0;
      const body: ImportResponse = { ...report, linksConnected };
      return { status: 200, body };
    } catch (error) {
      if (error instanceof ImportTooLargeError) {
        throw new ApiFailure(
          409,
          'IMPORT_TOO_LARGE',
          'this journal does not have room for what was selected',
        );
      }
      throw error;
    }
  });

  router.add('GET', '/vault/import/runs', (ctx) => {
    const handle = sessionOf(ctx);
    const runs = sessions.requireImportRuns(handle);
    const names = new Map(sessions.requireNotebooks(handle).list().map((n) => [hex(n.docId), n.title]));
    const entries = sessions.require(handle);
    const leftOf = (runId: Uint8Array): number => {
      const held = runs.entriesOf(runId).slice(runs.undoneThrough(runId));
      const here = entries.presence(held.map((e) => e.docId));
      return held.filter((e) => {
        const state = here.get(hex(e.docId));
        return e.action === 'created' ? state !== undefined : state === 'live';
      }).length;
    };
    const body: ImportRunList = {
      runs: runs.list().map((run) => ({
        runId: hex(run.runId),
        finishedAt: run.finishedAt,
        source: run.source,
        notebookTitle: run.notebookId === null ? null : (names.get(hex(run.notebookId)) ?? null),
        created: run.created,
        replaced: run.replaced,
        left: run.undoneAt === null ? leftOf(run.runId) : 0,
        undoneAt: run.undoneAt,
      })),
    };
    return { status: 200, body };
  });

  router.add('GET', '/vault/import/waiting', (ctx) => {
    const handle = sessionOf(ctx);
    const body: ImportWaitingResponse = {
      journals: waitingDayOneJournals(sessions.require(handle), sessions.requireNotebooks(handle)).map((j) => ({
        ...j,
        from: [...j.from],
      })),
    };
    return { status: 200, body };
  });

  router.add('POST', '/vault/import/waiting/connect', (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(ConnectWaitingRequest, ctx.body ?? {});
    const connected = connectDayOneJournal(
      sessions.require(handle),
      sessions.requireNotebooks(handle),
      request.journal,
      unhex(request.notebookId),
    );
    if (connected === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such notebook');
    const body: ConnectWaitingResponse = { linksConnected: connected };
    return { status: 200, body };
  });

  router.add('DELETE', '/vault/import/runs', (ctx) => {
    sessions.requireImportRuns(sessionOf(ctx)).clear();
    return { status: 204, body: null };
  });

  router.add('POST', '/vault/import/runs/:runId/undo', (ctx) => {
    const handle = sessionOf(ctx);
    const runId = unhex(ctx.params.runId ?? '');
    const request = parse(BatchRequest, ctx.body ?? {});
    const runs = sessions.requireImportRuns(handle);
    const from = runs.undoneThrough(runId);
    const reached = runs.entriesOf(runId).slice(from, request.limit === undefined ? undefined : from + request.limit);
    const report = undoImport(
      runId,
      {
        entries: sessions.require(handle),
        notebooks: sessions.requireNotebooks(handle),
        blobs: sessions.requireBlobs(handle),
        runs,
        fields: sessions.requireFields(handle),
      },
      request,
    );
    if (report === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such import, or it was undone already');
    const entries = sessions.require(handle);
    for (const entry of reached) {
      if (entry.action !== 'replaced') continue;
      const here = entries.get(entry.docId);
      if (here !== null) sessions.requireBlobs(handle).reconcile(entry.docId, attachmentIdsIn(here.bodyState).map(unhex));
    }
    const body: UndoImportResponse = report;
    return { status: 200, body };
  });

  router.add('POST', '/vault/export/lock-passphrase', (ctx) => {
    sessions.require(sessionOf(ctx));
    const body: ExportLockResponse = { passphrase: generateExportPassphrase(fillRandom) };
    return { status: 200, body };
  });

  router.add('POST', '/vault/export', async (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(ExportRequest, ctx.body);
    const password = utf8(request.password);

    if (!(await sessions.verifyPassword(handle, password, request.keyPin))) {
      throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'did not open');
    }

    let report: Awaited<ReturnType<typeof writeExport>>;
    try {
      report = await writeExport(
        {
          destination: request.destination,
          format: request.format,
          encrypted: request.encrypted,
          packaging: request.packaging,
          zipPassphrase: request.zipPassphrase,
          notebookId: request.notebookId === undefined ? undefined : unhex(request.notebookId),
        },
        {
          entries: sessions.require(handle),
          blobs: sessions.requireBlobs(handle),
          notebooks: sessions.requireNotebooks(handle),
          fields: sessions.requireFields(handle),
          pins: sessions.requirePins(handle),
          icons: sessions.requireIcons(handle),
          password,
          argon2id: sessions.argon2id,
          randomBytes: fillRandom,
          nowMs: () => Date.now(),
        },
      );
    } catch (error) {
      if (error instanceof NoSuchNotebookError) throw new ApiFailure(404, 'NOT_FOUND', error.message);
      throw classify(error, { writing: true }) ?? error;
    }

    const body: ExportResponse = report;
    return { status: 200, body };
  });

  router.add('POST', '/vault/destroy', async (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(DestroyVaultRequest, ctx.body);

    if (request.phrase !== phraseFor(request.erase === true)) {
      throw new ApiFailure(400, 'INVALID_REQUEST', 'the phrase does not match');
    }

    const outcome = await sessions.destroy(
      handle,
      utf8(request.password),
      request.newPassword === undefined ? undefined : utf8(request.newPassword),
      request.erase === true,
      request.keyPin,
    );
    const body: DestroyVaultResponse = outcome;
    return { status: 200, body };
  });

  router.add('POST', '/vault/lock', async () => {
    await sessions.lock();
    return { status: 204, body: null };
  });

  router.add('GET', '/entries', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const query = parse(ListEntriesQuery, {
      limit: ctx.query.get('limit') === null ? undefined : Number(ctx.query.get('limit')),
      cursor: ctx.query.get('cursor') ?? undefined,
      deleted: ctx.query.get('deleted') === 'true',
      tag: ctx.query.get('tag') ?? undefined,
    });
    const page = query.limit === undefined ? {} : { limit: query.limit };
    const entries =
      query.tag === undefined
        ? repo.list({ ...page, deleted: query.deleted })
        :
          repo.listByTag(query.tag, { ...page, showing: sessions.requireBlobs(sessionOf(ctx)).filesByTag().get(query.tag) ?? [] });
    const previews = repo.previews(entries.map((entry) => entry.docId));
    const roles = todoFieldsOf(sessions.requireFields(sessionOf(ctx)).list());
    const fileTags = sessions.requireBlobs(sessionOf(ctx)).fileTagsByEntry();
    return {
      status: 200,
      body: {
        entries: entries.map((entry) => {
          const fromFiles = fileTags.get(hex(entry.docId));
          return { ...summary(entry, previews.get(hex(entry.docId)), roles), ...(fromFiles === undefined ? {} : { fileTags: fromFiles }) };
        }),
        nextCursor: null,
      },
    };
  });

  router.add('POST', '/entries', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const books = sessions.requireNotebooks(sessionOf(ctx));
    const request = parse(CreateEntryRequest, ctx.body);
    const notebookId = unhex(request.notebookId);
    refusable(() => books.requireCanHoldNewEntry(notebookId));
    const docId = repo.create({
      title: request.title,
      bodyState:
        request.bodyState === undefined
          ? encodeState(documentWithText(request.body))
          : decodeBodyState(request.bodyState),
      tags: request.tags,
      notebookId,
    });
    return { status: 201, body: { docId: hex(docId) } };
  });

  router.add('GET', '/fields', (ctx) => {
    const fields = sessions.requireFields(sessionOf(ctx));
    const response: ListFieldsResponse = { fields: fields.list().map(fieldOf) };
    return { status: 200, body: response };
  });

  router.add('POST', '/fields', (ctx) => {
    const fields = sessions.requireFields(sessionOf(ctx));
    const request = parse(CreateFieldRequest, ctx.body);
    const fieldId = refusable(() => fields.create(request));
    return { status: 201, body: fieldOf(fields.get(fieldId)!) };
  });

  router.add('POST', '/fields/roles', (ctx) => {
    const fields = sessions.requireFields(sessionOf(ctx));
    const ids = refusable(() => fields.ensureRoles());
    const body: FieldRolesResponse = { todo: hex(ids.todo), done: hex(ids.done), due: hex(ids.due) };
    return { status: 200, body };
  });

  router.add('PUT', '/fields/order', (ctx) => {
    const fields = sessions.requireFields(sessionOf(ctx));
    const request = parse(OrderFieldsRequest, ctx.body);
    refusable(() => fields.order(request.fieldIds.map(unhex)));
    return { status: 204, body: null };
  });

  router.add('PATCH', '/fields/:fieldId', (ctx) => {
    const fields = sessions.requireFields(sessionOf(ctx));
    const request = parse(UpdateFieldRequest, ctx.body);
    const fieldId = unhex(ctx.params.fieldId ?? '');
    refusable(() =>
      fields.update(fieldId, {
        ...(request.name === undefined ? {} : { name: request.name }),
        ...(request.type === undefined ? {} : { type: request.type }),
        ...(request.options === undefined ? {} : { options: request.options }),
        ...(request.scope === undefined ? {} : { scope: request.scope }),
        ...(request.showName === undefined ? {} : { showName: request.showName }),
        ...(request.icon === undefined ? {} : { icon: request.icon }),
      }),
    );
    return { status: 200, body: fieldOf(fields.get(fieldId)!) };
  });

  router.add('GET', '/fields/:fieldId/usage', (ctx) => {
    const fields = sessions.requireFields(sessionOf(ctx));
    const fieldId = ctx.params.fieldId ?? '';
    if (fields.get(unhex(fieldId)) === null) throw new ApiFailure(409, 'FIELD_REFUSED', 'no-such-field');
    const response: FieldUsageResponse = { entries: sessions.require(sessionOf(ctx)).fieldUsage(fieldId) };
    return { status: 200, body: response };
  });

  router.add('DELETE', '/fields/:fieldId', (ctx) => {
    const fields = sessions.requireFields(sessionOf(ctx));
    refusable(() => fields.remove(unhex(ctx.params.fieldId ?? '')));
    return { status: 204, body: null };
  });

  const pinsOf = (handle: string | undefined): ListPinsResponse => {
    const live = sessions.requirePins(handle).list();
    if (live.length === 0) return { items: [] };
    const entries = sessions.require(handle);
    const names = new Map(sessions.requireNotebooks(handle).list({ deleted: false }).map((n) => [hex(n.docId), n.title]));
    const titled = (pin: LivePin) => ({
      ...pin,
      title: pin.kind === 'entry' ? (entries.get(unhex(pin.docId))?.title ?? '') : (names.get(pin.docId) ?? ''),
    });
    return {
      items: live.map((item) =>
        item.type === 'pin' ? { type: 'pin' as const, ...titled(item), colour: item.colour } : { ...item, pins: item.pins.map(titled) },
      ),
    };
  };

  const groupIdOf = (value: string | undefined): string => {
    if (value === undefined || !/^[0-9a-f]{32}$/.test(value)) {
      throw new ApiFailure(400, 'INVALID_REQUEST', 'malformed group id');
    }
    return value;
  };

  router.add('GET', '/pins', (ctx) => ({ status: 200, body: pinsOf(sessionOf(ctx)) }));

  router.add('POST', '/pins/groups', (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(CreatePinGroupRequest, ctx.body);
    refusable(() => sessions.requirePins(handle).createGroup(request.name));
    return { status: 200, body: pinsOf(handle) };
  });

  router.add('PATCH', '/pins/groups/:groupId', (ctx) => {
    const handle = sessionOf(ctx);
    const groupId = groupIdOf(ctx.params.groupId);
    const request = parse(UpdatePinGroupRequest, ctx.body);
    refusable(() =>
      sessions.requirePins(handle).updateGroup(groupId, {
        ...(request.name === undefined ? {} : { name: request.name }),
        ...(request.open === undefined ? {} : { open: request.open }),
      }),
    );
    return { status: 200, body: pinsOf(handle) };
  });

  router.add('DELETE', '/pins/groups/:groupId', (ctx) => {
    const handle = sessionOf(ctx);
    const groupId = groupIdOf(ctx.params.groupId);
    refusable(() => sessions.requirePins(handle).removeGroup(groupId));
    return { status: 200, body: pinsOf(handle) };
  });

  router.add('POST', '/pins/move', (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(MovePinRequest, ctx.body);
    refusable(() => sessions.requirePins(handle).move(request.subject, request.groupId, request.before));
    return { status: 200, body: pinsOf(handle) };
  });

  router.add('POST', '/pins/colour', (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(SetPinColourRequest, ctx.body);
    refusable(() => sessions.requirePins(handle).setColour(request.subject, request.colour));
    return { status: 200, body: pinsOf(handle) };
  });

  router.add('POST', '/pins/icon', (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(SetPinGroupIconRequest, ctx.body);
    refusable(() => sessions.requirePins(handle).setGroupIcon(request.groupId, request.icon));
    return { status: 200, body: pinsOf(handle) };
  });

  router.add('PUT', '/pins/:docId', (ctx) => {
    const handle = sessionOf(ctx);
    const docId = unhex(ctx.params.docId ?? '');
    const request = parse(PinRequest, ctx.body ?? {});
    refusable(() => sessions.requirePins(handle).pin(docId, request.groupId));
    return { status: 200, body: pinsOf(handle) };
  });

  router.add('DELETE', '/pins/:docId', (ctx) => {
    const handle = sessionOf(ctx);
    sessions.requirePins(handle).unpin(unhex(ctx.params.docId ?? ''));
    return { status: 200, body: pinsOf(handle) };
  });

  router.add('GET', '/notebooks', (ctx) => {
    const books = sessions.requireNotebooks(sessionOf(ctx));
    const query = parse(ListNotebooksQuery, { deleted: ctx.query.get('deleted') === 'true' });
    const icons = sessions.requireIcons(sessionOf(ctx)).notebooks();
    const response: ListNotebooksResponse = {
      notebooks: books.list({ deleted: query.deleted }).map((n) => ({
        docId: hex(n.docId),
        title: n.title,
        parentId: n.parentId === null ? null : hex(n.parentId),
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
        role: n.role,
        icon: icons[hex(n.docId)] ?? null,
        position: n.position,
      })),
    };
    return { status: 200, body: response };
  });

  router.add('PUT', '/notebooks/:docId/icon', (ctx) => {
    const request = parse(SetIconRequest, ctx.body);
    if (!sessions.requireIcons(sessionOf(ctx)).setNotebookIcon(unhex(ctx.params.docId ?? ''), request.icon)) {
      throw new ApiFailure(404, 'NOT_FOUND', 'no such notebook');
    }
    return { status: 204, body: null };
  });

  router.add('POST', '/notebooks', (ctx) => {
    const books = sessions.requireNotebooks(sessionOf(ctx));
    const request = parse(CreateNotebookRequest, ctx.body);
    const docId = refusable(() =>
      books.create({
        title: request.title,
        parentId: request.parentId === null ? null : unhex(request.parentId),
      }),
    );
    return { status: 201, body: { docId: hex(docId) } };
  });

  router.add('POST', '/notebooks/:docId/place', (ctx) => {
    const books = sessions.requireNotebooks(sessionOf(ctx));
    const request = parse(PlaceNotebookRequest, ctx.body);
    const docId = unhex(ctx.params.docId ?? '');
    refusable(() => books.place(docId, request.parentId === null ? null : unhex(request.parentId), request.order.map(unhex)));
    return { status: 204, body: null };
  });

  router.add('PATCH', '/notebooks/:docId', (ctx) => {
    const books = sessions.requireNotebooks(sessionOf(ctx));
    const request = parse(UpdateNotebookRequest, ctx.body);
    const docId = unhex(ctx.params.docId ?? '');
    refusable(() => {
      if (request.title !== undefined) books.rename(docId, request.title);
      if ('parentId' in request) {
        const parent = request.parentId;
        books.move(docId, parent === null || parent === undefined ? null : unhex(parent));
      }
    });
    return { status: 204, body: null };
  });

  router.add('GET', '/notebooks/:docId/contents', (ctx) => {
    const books = sessions.requireNotebooks(sessionOf(ctx));
    const contents = refusable(() => books.contentsOf(unhex(ctx.params.docId ?? '')));
    const response: NotebookContentsResponse = {
      directEntries: contents.directEntries,
      totalEntries: contents.totalEntries,
      descendants: contents.descendants.map((child) => ({
        docId: hex(child.docId),
        title: child.title,
        depth: child.depth,
        entries: child.entries,
      })),
    };
    return { status: 200, body: response };
  });

  router.add('DELETE', '/notebooks/:docId', (ctx) => {
    const books = sessions.requireNotebooks(sessionOf(ctx));
    const docId = unhex(ctx.params.docId ?? '');
    const query = parse(DeleteNotebookQuery, {
      permanent: ctx.query.get('permanent') === 'true',
    });

    if (!query.permanent) {
      refusable(() => books.remove(docId));
      return { status: 204, body: null };
    }

    if (purgeTrashedNotebook(trashOf(sessionOf(ctx)), docId) === null) {
      throw new ApiFailure(404, 'NOT_FOUND', 'no such notebook in the trash');
    }
    return { status: 204, body: null };
  });

  router.add('POST', '/notebooks/:docId/purge', (ctx) => {
    const request = parse(BatchRequest, ctx.body ?? {});
    const step = purgeTrashedNotebook(trashOf(sessionOf(ctx)), unhex(ctx.params.docId ?? ''), request);
    if (step === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such notebook in the trash');
    const body: PurgeNotebookResponse = step;
    return { status: 200, body };
  });

  router.add('POST', '/notebooks/:docId/dissolve', (ctx) => {
    const handle = sessionOf(ctx);
    const books = sessions.requireNotebooks(handle);
    const docId = unhex(ctx.params.docId ?? '');
    const moved = refusable(() => books.dissolve(docId));
    rescopeFields(sessions.requireFields(handle), docId, moved);
    const body: DissolveNotebookResponse = {
      entries: moved.entries,
      notebooks: moved.notebooks.length,
      entriesTo: moved.entriesTo === null ? null : hex(moved.entriesTo),
    };
    return { status: 200, body };
  });

  router.add('POST', '/trash/empty', (ctx) => {
    const request = parse(BatchRequest, ctx.body ?? {});
    const body: EmptyTrashResponse = sessions.emptyTrash(sessionOf(ctx), request);
    return { status: 200, body };
  });

  router.add('POST', '/notebooks/:docId/restore', (ctx) => {
    const books = sessions.requireNotebooks(sessionOf(ctx));
    if (!books.restore(unhex(ctx.params.docId ?? ''))) {
      throw new ApiFailure(404, 'NOT_FOUND', 'no such notebook in the trash');
    }
    return { status: 204, body: null };
  });

  router.add('PUT', '/entries/:docId/notebook', (ctx) => {
    const books = sessions.requireNotebooks(sessionOf(ctx));
    const request = parse(PlaceEntryRequest, ctx.body);
    refusable(() => books.placeEntry(unhex(ctx.params.docId ?? ''), unhex(request.notebookId)));
    return { status: 204, body: null };
  });

  router.add('GET', '/entries/:docId/sections', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const entry = repo.get(unhex(ctx.params.docId ?? ''));
    if (entry === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such entry');
    const body: EntrySectionsResponse = { sections: markdown.sectionsOf(entry.bodyState) };
    return { status: 200, body };
  });
  router.add('POST', '/entries/:docId/sections', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const docId = unhex(ctx.params.docId ?? '');
    const entry = repo.get(docId);
    if (entry === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such entry');
    if (entry.deletedAt !== null) throw new ApiFailure(404, 'NOT_FOUND', 'the entry is in the trash');
    const stamped = markdown.withAnchoredSections(entry.bodyState, fillRandom);
    if (stamped.changed) repo.writeBodyKeepingDates(docId, stamped.state);
    const body: EntrySectionsResponse = { sections: stamped.sections };
    return { status: 200, body };
  });

  router.add('PUT', '/entries/:docId/dates', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const request = parse(SetEntryDatesRequest, ctx.body);
    const docId = unhex(ctx.params.docId ?? '');

    const before = repo.get(docId);
    if (before === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such entry');
    const createdAt = request.createdAt ?? before.createdAt;
    const updatedAt = request.updatedAt ?? before.updatedAt;
    if (updatedAt < createdAt) {
      throw new ApiFailure(
        400,
        'INVALID_REQUEST',
        'an entry cannot have been last edited before it was created',
      );
    }

    const applied = repo.setDates(docId, {
      ...(request.createdAt === undefined ? {} : { createdAt: request.createdAt }),
      ...(request.updatedAt === undefined ? {} : { updatedAt: request.updatedAt }),
    });
    if (!applied) throw new ApiFailure(404, 'NOT_FOUND', 'no such entry');

    const entry = repo.get(docId)!;
    return { status: 200, body: detailOf(entry, todoFieldsOf(sessions.requireFields(sessionOf(ctx)).list())) };
  });

  router.add('GET', '/entries/search', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const number = (name: string): number | undefined => {
      const raw = ctx.query.get(name);
      return raw === null ? undefined : Number(raw);
    };
    const query = parse(SearchQuery, {
      q: ctx.query.get('q') ?? '',
      notebook: ctx.query.getAll('notebook'),
      tag: ctx.query.getAll('tag'),
      dateField: ctx.query.get('dateField') ?? undefined,
      from: number('from'),
      to: number('to'),
      attachment: ctx.query.getAll('attachment'),
      field: ctx.query.getAll('field'),
      limit: number('limit'),
      offset: number('offset'),
    });
    const types = query.field.length === 0 ? new Map<string, string>() : new Map(
      sessions.requireFields(sessionOf(ctx)).list().map((f) => [hex(f.fieldId), f.type]),
    );
    const fields = query.field.map((raw) => {
      const fieldId = raw.slice(0, 32);
      if (raw.length === 32) return { fieldId };
      const typed = raw.slice(33);
      const numeric = types.get(fieldId) === 'number' || types.get(fieldId) === 'rating';
      return { fieldId, value: numeric && Number.isFinite(Number(typed)) ? String(Number(typed)) : typed };
    });
    const found = repo.find({
      fields,
      q: query.q,
      notebooks: query.notebook.map((id) => unhex(id)),
      tags: query.tag,
      tagFiles: query.tag.length === 0 ? undefined : sessions.requireBlobs(sessionOf(ctx)).filesByTag(),
      dateField: query.dateField,
      from: query.from,
      to: query.to,
      blobs:
        query.attachment.length === 0
          ? undefined
          : sessions
              .requireBlobs(sessionOf(ctx))
              .mediaTypes()
              .filter((stored) => {
                const kind = attachmentKindOf(stored.mediaType);
                return kind !== null && query.attachment.includes(kind);
              })
              .map((stored) => stored.blobId),
      limit: query.limit,
      offset: query.offset,
    });
    const hitFileTags = sessions.requireBlobs(sessionOf(ctx)).fileTagsByEntry();
    const hits = found.hits.map((hit) => ({
      docId: hex(hit.docId),
      notebookId: hit.notebookId === null ? null : hex(hit.notebookId),
      title: hit.title,
      snippet: hit.snippet,
      score: hit.score,
      tags: [...hit.tags],
      ...(hitFileTags.get(hex(hit.docId)) === undefined ? {} : { fileTags: hitFileTags.get(hex(hit.docId)) }),
      ...(hit.inNote === true ? { inNote: true } : {}),
      createdAt: hit.createdAt,
      updatedAt: hit.updatedAt,
    }));
    return { status: 200, body: { hits, total: found.total } };
  });

  router.add('GET', '/entries/versions', (ctx) => {
    const body: VersionUsage = sessions.require(sessionOf(ctx)).versionUsage();
    return { status: 200, body };
  });

  router.add('DELETE', '/entries/versions', (ctx) => {
    const body: ForgetVersionsResponse = { forgotten: sessions.require(sessionOf(ctx)).forgetAllVersions() };
    return { status: 200, body };
  });

  router.add('GET', '/entries/versions/by-entry', (ctx) => {
    const found = sessions.require(sessionOf(ctx)).versionUsageByEntry(200);
    const body: VersionUsageByEntry = {
      entries: found.map((e) => ({ docId: hex(e.docId), title: e.title, trashed: e.trashed, count: e.count, byteLength: e.byteLength })),
    };
    return { status: 200, body };
  });

  router.add('GET', '/entries/trash/usage', (ctx) => {
    const query = parse(TrashUsageQuery, { entry: ctx.query.getAll('entry'), notebook: ctx.query.getAll('notebook') });
    const scope = { entries: query.entry.map(unhex), notebooks: query.notebook.map(unhex) };
    const repo = sessions.require(sessionOf(ctx));
    const files = sessions.requireBlobs(sessionOf(ctx)).releasePreview(repo.trashedIdsIn(scope));
    const body: TrashUsage = { ...repo.trashUsage(scope), ...files };
    return { status: 200, body };
  });

  router.add('GET', '/entries/tags', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const found = repo.tagsWithColours();
    const colours: Record<string, string> = {};
    for (const tag of found) if (tag.colour !== null) colours[tag.name] = tag.colour;
    const iconRepo = sessions.requireIcons(sessionOf(ctx));
    const icons: Record<string, string> = {};
    for (const tag of found) {
      const icon = iconRepo.tagIcon(tag.name);
      if (icon !== null) icons[tag.name] = icon;
    }
    const names = found.map((tag) => tag.name);
    for (const tag of sessions.requireBlobs(sessionOf(ctx)).filesByTag().keys()) {
      if (!names.includes(tag)) names.push(tag);
    }
    return { status: 200, body: { tags: names, colours, icons } };
  });

  router.add('POST', '/entries/tags/icon', (ctx) => {
    const request = parse(SetTagIconRequest, ctx.body);
    if (!sessions.requireIcons(sessionOf(ctx)).setTagIcon(request.tag, request.icon)) {
      throw new ApiFailure(404, 'NOT_FOUND', 'no entry carries that tag');
    }
    return { status: 204, body: null };
  });

  router.add('PUT', '/entries/:docId/icon', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const request = parse(SetIconRequest, ctx.body);
    const docId = unhex(ctx.params.docId ?? '');
    const entry = repo.get(docId);
    if (entry === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such entry');
    const next = withIcon(entry.bodyState, request.icon);
    if (next.changed) repo.writeBodyKeepingDates(docId, next.state);
    const body: EntryIconResponse = { docId: hex(docId), icon: request.icon };
    return { status: 200, body };
  });

  router.add('GET', '/entries/tags/overview', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const icons = sessions.requireIcons(sessionOf(ctx));
    const files = sessions.requireBlobs(sessionOf(ctx)).filesByTag();
    const tags: TagOverviewItem[] = repo.tagOverview().map((tag) => ({
      ...tag,
      files: files.get(tag.name)?.length ?? 0,
      icon: icons.tagIcon(tag.name),
    }));
    for (const [name, ids] of files) {
      if (!tags.some((tag) => tag.name === name)) tags.push({ name, live: 0, trashed: 0, files: ids.length, colour: null, icon: icons.tagIcon(name) });
    }
    tags.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const body: TagOverviewResponse = { tags };
    return { status: 200, body };
  });

  router.add('GET', '/entries/tags/usage', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const query = parse(TagQuery, { tag: ctx.query.get('tag') ?? '' });
    const body: TagUsageResponse = repo.tagUsage(query.tag);
    return { status: 200, body };
  });

  router.add('POST', '/entries/tags/delete', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const request = parse(DeleteTagRequest, ctx.body);
    const body: DeleteTagResponse = { entries: repo.removeTag(request.tag) };
    sessions.requireBlobs(sessionOf(ctx)).retag(request.tag, null);
    return { status: 200, body };
  });

  router.add('POST', '/entries/tags/rename', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const request = parse(RenameTagRequest, ctx.body);
    const body: RenameTagResponse = { entries: repo.renameTag(request.from, request.to) };
    sessions.requireBlobs(sessionOf(ctx)).retag(request.from, request.to);
    return { status: 200, body };
  });

  router.add('POST', '/entries/tags/colour', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const request = parse(SetTagColourRequest, ctx.body);
    if (!repo.setTagColour(request.tag, request.colour)) {
      throw new ApiFailure(404, 'NOT_FOUND', 'no entry carries that tag');
    }
    return { status: 204, body: null };
  });

  router.add('GET', '/entries/:docId', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const entry = repo.get(unhex(ctx.params.docId ?? ''));
    if (entry === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such entry');
    const blobs = sessions.requireBlobs(sessionOf(ctx));
    const byTag = new Map<string, { blobId: string; name: string | null }[]>();
    for (const id of new Set(attachmentIdsIn(entry.bodyState))) {
      const bytes = unhex(id);
      const said = blobs.detailsOf(bytes);
      for (const tag of said.tags) byTag.set(tag, [...(byTag.get(tag) ?? []), { blobId: id, name: blobs.nameOf(bytes) }]);
    }
    const fileTags = [...byTag.entries()].map(([tag, files]) => ({ tag, files }));
    return { status: 200, body: { ...detailOf(entry), fileTags } };
  });

  const versionedEntry = (ctx: { params: Record<string, string> }, repo: ReturnType<typeof sessions.require>) => {
    const docId = unhex(ctx.params.docId ?? '');
    const entry = repo.get(docId);
    if (entry === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such entry');
    return { docId, entry };
  };

  router.add('GET', '/entries/:docId/versions', (ctx) => {
    const session = sessionOf(ctx);
    const repo = sessions.require(session);
    const { docId, entry } = versionedEntry(ctx, repo);
    const fields = new Map(sessions.requireFields(session).list().map((f) => [hex(f.fieldId), f]));
    const summaries = repo.versions(docId);
    const opened = summaries.map((v) => repo.version(docId, v.versionId));
    const body: EntryVersionList = {
      versions: summaries.map((v, i) => {
        const before = opened[i];
        const after = i === 0 ? entry : opened[i - 1];
        const changes = before === null || before === undefined || after === null || after === undefined ? null : entryChanges(before, after);
        return {
          versionId: hex(v.versionId),
          takenAt: v.takenAt,
          reason: v.reason,
          byteLength: v.byteLength,
          ...(changes === null
            ? {}
            : {
                changes: {
                  words: changes.words,
                  title: before!.title !== after!.title,
                  ...(changes.words ? { text: textChange(wordsOf(before!.bodyState), wordsOf(after!.bodyState)) } : {}),
                  icon: changes.icon !== null,
                  ...(changes.notes === true ? { notes: true } : {}),
                  fields: changes.fields.map((c) => ({
                    fieldId: c.fieldId,
                    name: fields.get(c.fieldId)?.name ?? null,
                    type: fields.get(c.fieldId)?.type ?? null,
                    before: c.before,
                    after: c.after,
                  })),
                },
              }),
        };
      }),
    };
    return { status: 200, body };
  });

  const wordsOf = (state: Uint8Array): string => {
    try {
      return markdown.stateToMarkdown(state, { notes: false }).markdown;
    } catch {
      return '';
    }
  };

  const ownFileNames = (handle: string | undefined): { fileName: (blobId: string) => string | null } => {
    const blobs = sessions.requireBlobs(handle);
    return { fileName: (blobId) => (/^[0-9a-f]{32}$/.test(blobId) ? blobs.nameOf(unhex(blobId)) : null) };
  };

  router.add('GET', '/entries/:docId/versions/:versionId', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const { docId, entry } = versionedEntry(ctx, repo);
    const version = repo.version(docId, unhex(ctx.params.versionId ?? ''));
    if (version === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such version');
    const names = { ...ownFileNames(sessionOf(ctx)), notes: false };
    const was = markdown.stateToMarkdown(version.bodyState, names).markdown;
    const now = markdown.stateToMarkdown(entry.bodyState, names).markdown;
    const body: EntryVersionDetail = {
      versionId: hex(version.versionId),
      takenAt: version.takenAt,
      reason: version.reason,
      byteLength: version.byteLength,
      title: version.title,
      markdown: was,
      current: { title: entry.title, markdown: now },
      compared: compareTexts(versionLines(version.title, was), versionLines(entry.title, now)),
    };
    return { status: 200, body };
  });

  router.add('POST', '/entries/:docId/versions/:versionId/restore', (ctx) => {
    const session = sessionOf(ctx);
    const repo = sessions.require(session);
    const { docId } = versionedEntry(ctx, repo);
    if (!repo.restoreVersion(docId, unhex(ctx.params.versionId ?? ''))) {
      throw new ApiFailure(404, 'NOT_FOUND', 'no such version');
    }
    const entry = repo.get(docId)!;
    sessions.requireBlobs(session).reconcile(docId, attachmentIdsIn(entry.bodyState).map(unhex));
    return { status: 200, body: detailOf(entry) };
  });

  router.add('DELETE', '/entries/:docId/versions/:versionId', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const { docId } = versionedEntry(ctx, repo);
    if (!repo.forgetVersion(docId, unhex(ctx.params.versionId ?? ''))) throw new ApiFailure(404, 'NOT_FOUND', 'no such version');
    const body: ForgetVersionsResponse = { forgotten: 1 };
    return { status: 200, body };
  });

  router.add('DELETE', '/entries/:docId/versions', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const { docId } = versionedEntry(ctx, repo);
    const body: ForgetVersionsResponse = { forgotten: repo.forgetVersions(docId) };
    return { status: 200, body };
  });

  router.add('GET', '/entries/:docId/markdown', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const entry = repo.get(unhex(ctx.params.docId ?? ''));
    if (entry === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such entry');
    const body: EntryMarkdown = { markdown: markdown.stateToMarkdown(entry.bodyState, ownFileNames(sessionOf(ctx))).markdown };
    return { status: 200, body };
  });

  router.add('GET', '/entries/:docId/document', (ctx) => {
    const session = sessionOf(ctx);
    const body = readEntryDocument(unhex(ctx.params.docId ?? ''), {
      entries: sessions.require(session),
      blobs: sessions.requireBlobs(session),
      notebooks: sessions.requireNotebooks(session),
    });
    if (body === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such entry');
    return { status: 200, body };
  });

  router.add('PUT', '/entries/:docId/markdown', (ctx) => {
    const session = sessionOf(ctx);
    const repo = sessions.require(session);
    const request = parse(MarkdownEditRequest, ctx.body);
    const docId = unhex(ctx.params.docId ?? '');
    const entry = repo.get(docId);
    if (entry === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such entry');

    const written = markdown.withMarkdownOf(entry.bodyState, request.markdown, { noteId: () => markdown.newAnchor(fillRandom) });
    const withValues =
      request.fields === undefined
        ? null
        : withFieldValues(written.state, checkedFieldValues(sessions.requireFields(session), request.fields));
    const edit = withValues === null ? written : { changed: true, state: withValues };
    const title = request.title !== undefined && request.title !== entry.title ? request.title : undefined;
    const tags = request.tags !== undefined && JSON.stringify(request.tags) !== JSON.stringify(entry.tags) ? request.tags : undefined;
    const roles = todoFieldsOf(sessions.requireFields(session).list());
    if (!edit.changed && title === undefined && tags === undefined) return { status: 200, body: detailOf(entry, roles) };

    repo.update(
      docId,
      {
        ...(title === undefined ? {} : { title }),
        ...(tags === undefined ? {} : { tags }),
        ...(edit.changed ? { bodyState: edit.state } : {}),
      },
      request.startsSession === true && edit.changed ? { keepVersion: 'markdown' } : {},
    );
    if (edit.changed) sessions.requireBlobs(session).reconcile(docId, attachmentIdsIn(edit.state).map(unhex));
    return { status: 200, body: detailOf(repo.get(docId)!, todoFieldsOf(sessions.requireFields(sessionOf(ctx)).list())) };
  });

  router.add('POST', '/markdown/document', (ctx) => {
    sessions.require(sessionOf(ctx));
    const request = parse(ReadMarkdownRequest, ctx.body);
    if (request.frontMatter === true) {
      const note = markdown.parseMarkdown(request.markdown);
      const body: ReadMarkdownResponse = {
        content: note.doc.content as unknown as Record<string, unknown>[],
        frontMatter: note.frontMatter?.raw ?? null,
      };
      return { status: 200, body };
    }
    const body: ReadMarkdownResponse = {
      content: markdown.parseBody(request.markdown).doc.content as unknown as Record<string, unknown>[],
    };
    return { status: 200, body };
  });

  router.add('PATCH', '/entries/:docId', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const request = parse(UpdateEntryRequest, ctx.body ?? {});
    const docId = unhex(ctx.params.docId ?? '');

    let nextState: Uint8Array | undefined;
    if (request.bodyState !== undefined) {
      nextState = decodeBodyState(request.bodyState);
    } else if (request.body !== undefined) {
      const existing = repo.get(docId);
      const doc = documentFrom(existing?.bodyState ?? new Uint8Array(0));
      setText(doc, request.body);
      nextState = encodeState(doc);
    }

    if (request.fields !== undefined) {
      const values = checkedFieldValues(sessions.requireFields(sessionOf(ctx)), request.fields);
      const base = nextState ?? repo.get(docId)?.bodyState;
      if (base !== undefined) nextState = withFieldValues(base, values) ?? nextState;
    }

    const applied = repo.update(
      docId,
      {
        ...(request.title === undefined ? {} : { title: request.title }),
        ...(nextState === undefined ? {} : { bodyState: nextState }),
        ...(request.tags === undefined ? {} : { tags: request.tags }),
      },
      request.startsSession === true ? { keepVersion: 'session' } : {},
    );
    if (!applied) throw new ApiFailure(404, 'NOT_FOUND', 'no such entry');

    if (nextState !== undefined) {
      sessions.requireBlobs(sessionOf(ctx)).reconcile(docId, attachmentIdsIn(nextState).map(unhex));
    }

    const entry = repo.get(docId)!;
    return { status: 200, body: detailOf(entry, todoFieldsOf(sessions.requireFields(sessionOf(ctx)).list())) };
  });

  router.add('DELETE', '/entries/:docId', (ctx) => {
    const repo = sessions.require(sessionOf(ctx));
    const docId = unhex(ctx.params.docId ?? '');
    const query = parse(DeleteEntryQuery, { permanent: ctx.query.get('permanent') === 'true' });

    if (!query.permanent) {
      if (!repo.softDelete(docId)) throw new ApiFailure(404, 'NOT_FOUND', 'no such entry');
      return { status: 204, body: null };
    }

    if (!destroyEntry({ entries: repo, blobs: sessions.requireBlobs(sessionOf(ctx)) }, docId)) {
      throw new ApiFailure(404, 'NOT_FOUND', 'no such entry');
    }
    return { status: 204, body: null };
  });

  router.add('GET', '/spelling', (ctx) => {
    const body: SpellingWords = { words: sessions.requireSpelling(sessionOf(ctx)).words() };
    return { status: 200, body };
  });

  router.add('PATCH', '/spelling', (ctx) => {
    const spelling = sessions.requireSpelling(sessionOf(ctx));
    const request = parse(SpellingPatch, ctx.body);
    for (const word of request.remove ?? []) spelling.remove(word);
    for (const word of request.add ?? []) {
      if (!spelling.add(word)) throw new ApiFailure(400, 'INVALID_REQUEST', 'that is not a word spellcheck can keep');
    }
    const body: SpellingWords = { words: spelling.words() };
    return { status: 200, body };
  });

  router.add('GET', '/settings', (ctx) => {
    const handle = sessionOf(ctx);
    return {
      status: 200,
      body: {
        attachmentMetadataPolicy: sessions.attachmentMetadataPolicy(handle),
        imageOptimisation: sessions.imageOptimisation(handle),
        webPictures: sessions.webPictures(handle),
        guidance: sessions.securityGuidance(handle),
        autoLock: sessions.autoLock(handle),
        writing: sessions.writing(handle),
        view: sessions.view(handle),
        shortcuts: sessions.shortcuts(handle),
        trash: sessions.trashSettings(handle),
        documentExport: sessions.documentExport(handle),
        backup: sessions.backupSettings(handle),
        recoveryWordsDue:
          !sessions.securityGuidance(handle).recoveryWordsOffered && !sessions.recoveryState(handle).exists,
      },
    };
  });

  router.add('PATCH', '/settings', (ctx) => {
    const handle = sessionOf(ctx);
    const request = parse(UpdateSettingsRequest, ctx.body);
    const shortcuts =
      request.shortcuts === undefined
        ? sessions.shortcuts(handle)
        : sessions.setShortcuts(handle, request.shortcuts);
    const policy =
      request.attachmentMetadataPolicy === undefined
        ? sessions.attachmentMetadataPolicy(handle)
        : sessions.setAttachmentMetadataPolicy(handle, request.attachmentMetadataPolicy);
    const optimisation =
      request.imageOptimisation === undefined
        ? sessions.imageOptimisation(handle)
        : sessions.setImageOptimisation(handle, request.imageOptimisation);
    const webPictures =
      request.webPictures === undefined
        ? sessions.webPictures(handle)
        : sessions.setWebPictures(handle, request.webPictures);
    const guidance =
      request.guidance === undefined
        ? sessions.securityGuidance(handle)
        : sessions.setSecurityGuidance(handle, request.guidance);
    const autoLock =
      request.autoLock === undefined
        ? sessions.autoLock(handle)
        : sessions.setAutoLock(handle, request.autoLock);
    const writing =
      request.writing === undefined
        ? sessions.writing(handle)
        : sessions.setWriting(handle, request.writing);
    const view =
      request.view === undefined ? sessions.view(handle) : sessions.setView(handle, request.view);
    const trash =
      request.trash === undefined
        ? sessions.trashSettings(handle)
        : sessions.setTrashSettings(handle, request.trash);
    const documentExport =
      request.documentExport === undefined
        ? sessions.documentExport(handle)
        : sessions.setDocumentExport(handle, request.documentExport);
    const backup =
      request.backup === undefined ? sessions.backupSettings(handle) : sessions.setBackupSettings(handle, request.backup);
    return {
      status: 200,
      body: {
        attachmentMetadataPolicy: policy,
        imageOptimisation: optimisation,
        webPictures,
        guidance,
        autoLock,
        writing,
        view,
        shortcuts,
        trash,
        documentExport,
        backup,
        recoveryWordsDue: !guidance.recoveryWordsOffered && !sessions.recoveryState(handle).exists,
      },
    };
  });

  router.add('POST', '/attachments', (ctx) => {
    const handle = sessionOf(ctx);
    const blobs = sessions.requireBlobs(handle);
    const request = parse(CreateAttachmentRequest, ctx.body);

    const supplied = new Uint8Array(Buffer.from(request.data, 'base64'));

    const policy = resolveMetadataPolicy(
      sessions.attachmentMetadataPolicy(handle),
      request.metadataPolicy,
    );
    const scrub = applyMetadataPolicy(policy, supplied);

    const capacity = sessions.attachmentCapacity(handle);
    if (scrub.bytes.byteLength > capacity.maxBytes && !blobs.holds(scrub.bytes)) {
      throw new ApiFailure(
        413,
        'ATTACHMENT_TOO_LARGE',
        `this file needs ${String(scrub.bytes.byteLength - capacity.maxBytes)} bytes more room ` +
          `than this journal can take in one write`,
      );
    }

    const heard = request.mediaType.startsWith('image/') ? null : audioMediaTypeOf(scrub.bytes);
    const kept = request.mediaType.startsWith('image/') ? request.mediaType : (heard ?? documentMediaTypeOf(scrub.bytes, request.mediaType));
    const stored = blobs.put(scrub.bytes, kept, request.storedAs, request.name);
    if (request.source !== undefined && blobs.detailsOf(stored.blobId).source === null) {
      blobs.setDetails(stored.blobId, { source: { kind: 'web', address: request.source.address, savedAt: Date.now() } });
    }
    return {
      status: 201,
      body: {
        blobId: hex(stored.blobId),
        mediaType: stored.mediaType,
        byteLength: stored.byteLength,
        metadata: {
          policy,
          scrubbed: scrub.removedBytes > 0,
          recognised: scrub.recognised,
          removedBytes: scrub.removedBytes,
        },
      },
    };
  });

  router.add('GET', '/attachments/:blobId/about', (ctx) => {
    const blobs = sessions.requireBlobs(sessionOf(ctx));
    const found = blobs.describe(unhex(ctx.params.blobId ?? ''));
    if (found === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such attachment');
    const body: AttachmentAbout = {
      blobId: hex(found.blobId),
      mediaType: found.mediaType,
      byteLength: found.byteLength,
      createdAt: found.createdAt,
      name: blobs.nameOf(found.blobId),
      details: (({ description, tags, source }) => ({ description, tags: [...tags], source }))(blobs.detailsOf(found.blobId)),
    };
    return { status: 200, body };
  });

  router.add('GET', '/attachments/:blobId/metadata', (ctx) => {
    const blobs = sessions.requireBlobs(sessionOf(ctx));
    const held = blobs.get(unhex(ctx.params.blobId ?? ''));
    if (held === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such attachment');
    const details = held.mediaType.startsWith('image/') ? readImageMetadata(held.bytes) : null;
    const body: ImageMetadataResponse = { readable: details !== null, details: details ?? [] };
    return { status: 200, body };
  });

  router.add('POST', '/attachments/:blobId/metadata', (ctx) => {
    const handle = sessionOf(ctx);
    const blobs = sessions.requireBlobs(handle);
    const repo = sessions.require(handle);
    const request = parse(ChangeImageMetadataRequest, ctx.body);
    const asHex = ctx.params.blobId ?? '';
    const id = unhex(asHex);
    const held = blobs.get(id);
    if (held === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such attachment');

    const refused = (outcome: ChangeImageMetadataResponse['outcome']): { status: number; body: ChangeImageMetadataResponse } => ({
      status: 200,
      body: { outcome, was: asHex, now: asHex, entriesChanged: 0, details: readImageMetadata(held.bytes) ?? [] },
    });
    if (!held.mediaType.startsWith('image/')) return refused('unreadable');

    const next = changeImageMetadata(held.bytes, 'remove' in request ? { id: request.id, remove: true } : { id: request.id, value: request.value });
    if (typeof next === 'string') return refused(next);

    const result = rewriteAttachment(
      repo,
      blobs,
      id,
      { bytes: next, mediaType: held.mediaType, storedAs: blobs.storedAsOf(id) ?? 'as-supplied' },
      hex,
      unhex,
    );
    if (result === 'unchanged') return refused('unchanged');
    if (typeof result === 'string') throw new ApiFailure(500, 'INTERNAL', 'the file could not be replaced');

    const body: ChangeImageMetadataResponse = {
      outcome: 'changed',
      was: asHex,
      now: hex(result.blobId),
      entriesChanged: result.entriesChanged,
      details: readImageMetadata(next) ?? [],
    };
    return { status: 200, body };
  });

  router.add('POST', '/attachments/repack', (ctx) => {
    const request = parse(RepackAttachmentsRequest, ctx.body);
    const done = sessions.requireBlobs(sessionOf(ctx)).repack(request.limit);
    const body: RepackAttachmentsResponse = { repacked: done.repacked, remaining: done.remaining, failed: done.failed };
    return { status: 200, body };
  });

  router.add('PUT', '/attachments/:blobId/details', (ctx) => {
    const blobs = sessions.requireBlobs(sessionOf(ctx));
    const request = parse(SetAttachmentDetailsRequest, ctx.body);
    const kept = blobs.setDetails(unhex(ctx.params.blobId ?? ''), {
      ...(request.description === undefined ? {} : { description: request.description }),
      ...(request.tags === undefined ? {} : { tags: request.tags }),
    });
    if (kept === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such attachment');
    const body: AttachmentDetails = { description: kept.description, tags: [...kept.tags], source: kept.source };
    return { status: 200, body };
  });

  router.add('PUT', '/attachments/:blobId/name', (ctx) => {
    const blobs = sessions.requireBlobs(sessionOf(ctx));
    const request = parse(RenameAttachmentRequest, ctx.body);
    const id = unhex(ctx.params.blobId ?? '');
    if (!blobs.rename(id, request.name)) throw new ApiFailure(404, 'NOT_FOUND', 'no such attachment');
    const body: RenameAttachmentResponse = { name: blobs.nameOf(id) };
    return { status: 200, body };
  });

  router.add('GET', '/attachments/:blobId/entries', (ctx) => {
    const handle = sessionOf(ctx);
    const blobs = sessions.requireBlobs(handle);
    const repo = sessions.require(handle);
    const id = unhex(ctx.params.blobId ?? '');
    if (!blobs.has(id)) {
      throw new ApiFailure(404, 'NOT_FOUND', 'no such attachment');
    }
    const body: AttachmentEntriesResponse = { entries: [] };
    for (const docId of blobs.entriesShowing(id)) {
      const entry = repo.get(docId);
      if (entry === null) continue;
      body.entries.push({ docId: hex(docId), title: entry.title, trashed: entry.deletedAt !== null });
    }
    return { status: 200, body };
  });

  router.add('GET', '/attachments/:blobId', (ctx) => {
    const blobs = sessions.requireBlobs(sessionOf(ctx));
    const found = blobs.get(unhex(ctx.params.blobId ?? ''));
    if (found === null) throw new ApiFailure(404, 'NOT_FOUND', 'no such attachment');
    return {
      status: 200,
      body: {
        blobId: ctx.params.blobId,
        mediaType: found.mediaType,
        byteLength: found.bytes.length,
        data: Buffer.from(found.bytes).toString('base64'),
        storedAs: blobs.storedAsOf(unhex(ctx.params.blobId ?? '')) ?? 'unknown',
      },
    };
  });

  router.add('GET', '/attachments', (ctx) => {
    const blobs = sessions.requireBlobs(sessionOf(ctx));
    const repo = sessions.require(sessionOf(ctx));
    let stored = blobs.list();
    const unnamed = stored.filter((item) => item.name === null && item.references > 0);
    if (unnamed.length > 0) {
      const opened = new Map<string, ReadonlyMap<string, string>>();
      let named = 0;
      for (const item of unnamed) {
        for (const docId of blobs.entriesShowing(item.blobId)) {
          const key = hex(docId);
          let names = opened.get(key);
          if (names === undefined) {
            const entry = repo.get(docId);
            names = entry === null ? new Map() : attachmentNamesIn(entry.bodyState);
            opened.set(key, names);
          }
          const name = names.get(hex(item.blobId));
          if (name !== undefined) {
            blobs.rename(item.blobId, name);
            named += 1;
            break;
          }
        }
      }
      if (named > 0) stored = blobs.list();
    }
    const body: StoredAttachmentsResponse = {
      attachments: stored.map((item) => ({
        blobId: hex(item.blobId),
        mediaType: item.mediaType,
        byteLength: item.byteLength,
        createdAt: item.createdAt,
        storedAs: item.storedAs ?? 'unknown',
        metadata: item.metadata ?? 'unknown',
        name: item.name,
        details: { description: item.details.description, tags: [...item.details.tags], source: item.details.source },
        storedBytes: item.storedBytes,
        repackSavesBytes: item.repackSavesBytes,
        references: item.references,
      })),
      totalBytes: stored.reduce((sum, item) => sum + item.byteLength, 0),
      missing: missingReferences(sessionOf(ctx)),
    };
    return { status: 200, body };
  });

  router.add('POST', '/attachments/delete', (ctx) => {
    const handle = sessionOf(ctx);
    const blobs = sessions.requireBlobs(handle);
    const repo = sessions.require(handle);
    const request = parse(DeleteAttachmentsRequest, ctx.body);

    const deleted: string[] = [];
    const failed: string[] = [];
    let freedBytes = 0;
    let entriesChanged = 0;

    for (const asHex of request.blobIds) {
      const id = unhex(asHex);
      const size = blobs.describe(id)?.byteLength;
      if (size === undefined) continue;

      let detached = true;
      for (const docId of blobs.entriesShowing(id)) {
        const entry = repo.get(docId);
        if (entry === null) continue;
        const next = withoutAttachment(entry.bodyState, asHex);
        if (!repo.update(docId, { bodyState: next })) {
          detached = false;
          break;
        }
        blobs.reconcile(docId, attachmentIdsIn(next).map(unhex));
        entriesChanged += 1;
      }

      if (!detached) {
        failed.push(asHex);
        continue;
      }

      const stillHere = blobs.describe(id) !== null;
      if (stillHere && blobs.removeMany([id]).deleted.length === 0) {
        failed.push(asHex);
        continue;
      }
      deleted.push(asHex);
      freedBytes += size;
    }

    const body: DeleteAttachmentsResponse = {
      deleted,
      stillReferenced: failed,
      freedBytes,
      entriesChanged,
    };
    return { status: 200, body };
  });

  router.add('POST', '/attachments/replace', (ctx) => {
    const handle = sessionOf(ctx);
    const blobs = sessions.requireBlobs(handle);
    const repo = sessions.require(handle);
    const request = parse(ReplaceAttachmentRequest, ctx.body);

    const id = unhex(request.blobId);
    const policy = resolveMetadataPolicy(sessions.attachmentMetadataPolicy(handle), request.metadataPolicy);
    const scrub = applyMetadataPolicy(policy, new Uint8Array(Buffer.from(request.data, 'base64')));
    const bytes = scrub.bytes;
    const mediaType = request.mediaType.startsWith('image/')
      ? request.mediaType
      : (audioMediaTypeOf(bytes) ?? documentMediaTypeOf(bytes, request.mediaType));
    const metadata = { policy, scrubbed: scrub.removedBytes > 0, recognised: scrub.recognised, removedBytes: scrub.removedBytes };

    const capacity = sessions.attachmentCapacity(handle);
    if (bytes.byteLength > capacity.maxBytes && !blobs.holds(bytes)) {
      throw new ApiFailure(
        413,
        'ATTACHMENT_TOO_LARGE',
        `this file needs ${String(bytes.byteLength - capacity.maxBytes)} bytes more room ` +
          `than this journal can take in one write`,
      );
    }

    const missingHere = blobs.describe(id) === null;
    const result = missingHere
      ? fillMissingAttachment(
          repo,
          blobs,
          request.blobId,
          { bytes, mediaType, storedAs: request.storedAs },
          hex,
          unhex,
        )
      : rewriteAttachment(
          repo,
          blobs,
          id,
          { bytes, mediaType, storedAs: request.storedAs },
          hex,
          unhex,
        );

    if (result === 'not-found') throw new ApiFailure(404, 'NOT_FOUND', 'no such attachment');
    if (result === 'unchanged') {
      const held = blobs.describe(id)!;
      const body: ReplaceAttachmentResponse = {
        was: request.blobId,
        now: request.blobId,
        beforeBytes: held.byteLength,
        afterBytes: held.byteLength,
        entriesChanged: 0,
        metadata,
      };
      return { status: 200, body };
    }
    if (typeof result === 'string') {
      throw new ApiFailure(500, 'INTERNAL', 'the file could not be replaced');
    }

    const body: ReplaceAttachmentResponse = {
      was: request.blobId,
      now: hex(result.blobId),
      beforeBytes: result.beforeBytes,
      afterBytes: result.afterBytes,
      entriesChanged: result.entriesChanged,
      metadata,
    };
    return { status: 200, body };
  });

  router.add('POST', '/attachments/scrub', (ctx) => {
    const handle = sessionOf(ctx);
    const blobs = sessions.requireBlobs(handle);
    const repo = sessions.require(handle);
    const request = parse(ScrubAttachmentsRequest, ctx.body);

    const files: ScrubAttachmentsResponse['files'] = [];
    let removedBytes = 0;
    let entriesChanged = 0;

    for (const asHex of request.blobIds) {
      const id = unhex(asHex);
      const held = blobs.get(id);
      if (held === null) {
        files.push({ was: asHex, now: asHex, removedBytes: 0, entriesChanged: 0, outcome: 'failed' });
        continue;
      }

      const scrubbed = scrubAttachment(held.bytes);

      if (!scrubbed.recognised) {
        blobs.measureMetadata(id, held.bytes);
        files.push({
          was: asHex,
          now: asHex,
          removedBytes: 0,
          entriesChanged: 0,
          outcome: 'unrecognised',
        });
        continue;
      }

      const result = rewriteAttachment(
        repo,
        blobs,
        id,
        {
          bytes: scrubbed.bytes,
          mediaType: held.mediaType,
          storedAs: blobs.storedAsOf(id) ?? 'as-supplied',
        },
        hex,
        unhex,
      );

      if (result === 'unchanged') {
        blobs.measureMetadata(id, held.bytes);
        files.push({
          was: asHex,
          now: asHex,
          removedBytes: 0,
          entriesChanged: 0,
          outcome: 'nothing-to-remove',
        });
        continue;
      }
      if (typeof result === 'string') {
        files.push({ was: asHex, now: asHex, removedBytes: 0, entriesChanged: 0, outcome: 'failed' });
        continue;
      }

      files.push({
        was: asHex,
        now: hex(result.blobId),
        removedBytes: scrubbed.removedBytes,
        entriesChanged: result.entriesChanged,
        outcome: 'scrubbed',
      });
      removedBytes += scrubbed.removedBytes;
      entriesChanged += result.entriesChanged;
    }

    const body: ScrubAttachmentsResponse = { files, removedBytes, entriesChanged };
    return { status: 200, body };
  });

  router.add('POST', '/entries/:docId/restore', (ctx) => {
    const session = sessionOf(ctx);
    const repo = sessions.require(session);
    const docId = unhex(ctx.params.docId ?? '');
    if (!repo.restore(docId)) {
      throw new ApiFailure(404, 'NOT_FOUND', 'no such entry');
    }
    sessions.requireNotebooks(session).adopt(docId);
    return { status: 204, body: null };
  });

  return router;
}

export function sharesPasswordByKey(passwords: readonly string[], withKey: readonly boolean[] | undefined): boolean | null {
  const groups = new Map<string, boolean[]>();
  passwords.forEach((password, i) => groups.set(password, [...(groups.get(password) ?? []), withKey?.[i] === true]));
  let leans = false;
  for (const keys of groups.values()) {
    if (keys.length > 2 || (keys.length === 2 && keys[0] === keys[1])) return null;
    if (keys.length === 2) leans = true;
  }
  return leans;
}
