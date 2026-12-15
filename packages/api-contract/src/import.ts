import { z } from 'zod';
import { FieldType } from './fields.js';

import { ImportSourceApp } from './import-sources.js';

const Source = z.object({
  app: ImportSourceApp,
  source: z.string().min(1).max(4096),
  more: z.array(z.string().min(1).max(4096)).max(99).optional(),
  password: z.string().min(1).max(1024).optional(),
});

export const ImportPreviewRequest = Source;

export const ImportIdentifyRequest = z.object({ app: ImportSourceApp, source: z.string().min(1).max(4096) });

export const ImportIdentifyResponse = z.object({
  kind: z.enum(['archive', 'json', 'dayone', 'obsidian', 'joplin', 'joplin-encrypted', 'markdown', 'locked-zip', 'too-large', 'unknown']),
  needsPassword: z.boolean(),
  app: ImportSourceApp.nullable(),
  accepted: z.boolean(),
});
export type ImportIdentifyResponse = z.infer<typeof ImportIdentifyResponse>;

const RecordId = z.string().regex(/^[0-9a-f]{32}$/u);

export const ReviewNotebook = z.object({
  id: RecordId,
  title: z.string(),
  parentId: RecordId.nullable(),
});

export const ReviewField = z.object({
  id: RecordId,
  name: z.string(),
  type: FieldType,
  options: z.array(z.string()),
  entries: z.number().int().nonnegative(),
  match: z.object({ fieldId: RecordId, name: z.string(), same: z.boolean() }).nullable(),
  pins: z.boolean().default(false),
});

export const ReviewFieldChoice = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('new') }),
  z.object({ kind: z.literal('into'), fieldId: RecordId }),
  z.object({ kind: z.literal('leave') }),
  z.object({ kind: z.literal('pin') }),
]);
export type ReviewFieldChoice = z.infer<typeof ReviewFieldChoice>;

export const ReviewTag = z.object({
  name: z.string(),
  entries: z.number().int().nonnegative(),
  noise: z.boolean(),
});
export type ReviewTag = z.infer<typeof ReviewTag>;

export const ReviewEntry = z.object({
  id: RecordId,
  title: z.string(),
  notebookId: RecordId.nullable(),
  byteLength: z.number().int().nonnegative(),
  alreadyHere: z.boolean(),
  changed: z.boolean(),
  hereTitle: z.string().nullable(),
  updatedAt: z.number().int(),
  hereUpdatedAt: z.number().int().nullable(),
  trashed: z.boolean(),
  kept: z.record(z.string(), z.number().int().nonnegative()).optional(),
  unsupported: z
    .object({
      video: z.number().int().nonnegative(),
      audio: z.number().int().nonnegative(),
      pdf: z.number().int().nonnegative(),
    })
    .optional(),
});

export const ReviewAttachment = z.object({
  id: z.string(),
  mediaType: z.string(),
  byteLength: z.number().int().nonnegative(),
  state: z.enum(['new', 'already-here', 'missing', 'too-large']),
  entries: z.array(RecordId),
  fills: z.boolean(),
});

export const ImportRoom = z.object({
  usedBytes: z.number().int().nonnegative(),
  ceilingBytes: z.number().int().nonnegative(),
  regionBytes: z.number().int().nonnegative(),
  rotationBytes: z.number().int().nonnegative(),
  notebookBytes: z.number().int().nonnegative(),
});

export const ImportPreviewResponse = z.object({
  reviewId: RecordId,
  source: z.enum(['wrenmi', 'dayone', 'obsidian', 'joplin', 'markdown']).optional(),
  leftOut: z
    .object({
      settings: z.number().int().nonnegative(),
      canvas: z.number().int().nonnegative(),
      other: z.number().int().nonnegative(),
      bookmarks: z.number().int().nonnegative(),
      embeds: z.number().int().nonnegative(),
    })
    .optional(),
  joplinLeftOut: z
    .object({
      encrypted: z.number().int().nonnegative(),
      unused: z.number().int().nonnegative(),
      files: z.number().int().nonnegative(),
      revisions: z.number().int().nonnegative(),
      pages: z.number().int().nonnegative().default(0),
      emptyTags: z.number().int().nonnegative().default(0),
    })
    .optional(),
  unchecked: z.object({ format: z.string(), version: z.string() }).optional(),
  notebooks: z.array(ReviewNotebook),
  fields: z.array(ReviewField).default([]),
  tags: z.array(ReviewTag).default([]),
  entries: z.array(ReviewEntry),
  attachments: z.array(ReviewAttachment),
  room: ImportRoom,
});

export const ImportReviewAttachmentResponse = z.object({
  mediaType: z.string(),
  data: z.string(),
});

export const ImportReviewCloseRequest = z.object({ reviewId: RecordId });

export const ImportRequest = z.object({
  reviewId: RecordId,
  entries: z.array(RecordId).max(1_000_000),
  notebooks: z.array(RecordId).max(1_000_000),
  attachments: z.array(z.string()).max(1_000_000),
  replace: z.array(RecordId).max(1_000_000),
  copy: z.array(RecordId).max(1_000_000),
  fields: z.record(RecordId, ReviewFieldChoice).optional(),
  leaveOutTags: z.array(z.string().max(1000)).max(1_000_000).optional(),
});

export const ImportResponse = z.object({
  entriesWritten: z.number().int().nonnegative(),
  entriesReplaced: z.number().int().nonnegative(),
  entriesCopied: z.number().int().nonnegative(),
  notebookTitle: z.string().nullable(),
  notebooksCreated: z.number().int().nonnegative(),
  fieldsCreated: z.number().int().nonnegative().default(0),
  entriesSkipped: z.number().int().nonnegative(),
  attachmentsWritten: z.number().int().nonnegative(),
  attachmentsMissing: z.number().int().nonnegative(),
  attachmentsWithoutRoom: z.number().int().nonnegative(),
  fillAfter: z.number(),
  losesRotation: z.boolean(),
  runId: RecordId.nullable(),
  linksConnected: z.number().int().nonnegative().optional(),
});

export const ImportRunSummary = z.object({
  runId: RecordId,
  finishedAt: z.number().int(),
  source: z.enum(['wrenmi', 'dayone', 'obsidian', 'joplin', 'markdown']),
  notebookTitle: z.string().nullable(),
  created: z.number().int().nonnegative(),
  replaced: z.number().int().nonnegative(),
  left: z.number().int().nonnegative(),
  undoneAt: z.number().int().nullable(),
});
export type ImportRunSummary = z.infer<typeof ImportRunSummary>;

export const WaitingJournal = z.object({
  journal: z.string().nullable(),
  address: z.string().nullable(),
  links: z.number().int().nonnegative(),
  from: z.array(z.string()),
});
export const ImportWaitingResponse = z.object({ journals: z.array(WaitingJournal) });
export type WaitingJournal = z.infer<typeof WaitingJournal>;
export type ImportWaitingResponse = z.infer<typeof ImportWaitingResponse>;

export const ConnectWaitingRequest = z.object({
  journal: z.string().regex(/^\d{1,32}$/u),
  notebookId: RecordId,
});
export const ConnectWaitingResponse = z.object({ linksConnected: z.number().int().nonnegative() });
export type ConnectWaitingRequest = z.infer<typeof ConnectWaitingRequest>;
export type ConnectWaitingResponse = z.infer<typeof ConnectWaitingResponse>;

export const ImportRunList = z.object({ runs: z.array(ImportRunSummary) });
export type ImportRunList = z.infer<typeof ImportRunList>;

export const UndoImportResponse = z.object({
  deleted: z.number().int().nonnegative(),
  restored: z.number().int().nonnegative(),
  untouched: z.number().int().nonnegative(),
  done: z.boolean(),
});
export type UndoImportResponse = z.infer<typeof UndoImportResponse>;

export type ImportPreviewResponse = z.infer<typeof ImportPreviewResponse>;
export type ReviewNotebook = z.infer<typeof ReviewNotebook>;
export type ReviewField = z.infer<typeof ReviewField>;
export type ReviewEntry = z.infer<typeof ReviewEntry>;
export type ReviewAttachment = z.infer<typeof ReviewAttachment>;
export type ImportRoom = z.infer<typeof ImportRoom>;
export type ImportReviewAttachmentResponse = z.infer<typeof ImportReviewAttachmentResponse>;
export type ImportRequest = z.infer<typeof ImportRequest>;
export type ImportResponse = z.infer<typeof ImportResponse>;
