import { z } from 'zod';
import { DocId } from './common.js';
import { Icon } from './icons.js';

export const MAX_NOTEBOOK_DEPTH = 10;

export const NotebookRole = z.enum(['uncategorised']);
export type NotebookRole = z.infer<typeof NotebookRole>;

export const Notebook = z.object({
  docId: DocId,
  title: z.string(),
  parentId: DocId.nullable(),
  createdAt: z.int(),
  updatedAt: z.int(),
  role: NotebookRole.nullable().default(null),
  icon: Icon.nullable().optional(),
  position: z.int().nonnegative().nullable().optional(),
});
export type Notebook = z.infer<typeof Notebook>;

export const ListNotebooksResponse = z.object({
  notebooks: z.array(Notebook),
});
export type ListNotebooksResponse = z.infer<typeof ListNotebooksResponse>;

export const ListNotebooksQuery = z.object({
  deleted: z.boolean().default(false),
});
export type ListNotebooksQuery = z.infer<typeof ListNotebooksQuery>;

export const NotebookDescendant = z.object({
  docId: DocId,
  title: z.string(),
  depth: z.int(),
  entries: z.int(),
});
export type NotebookDescendant = z.infer<typeof NotebookDescendant>;

export const NotebookContentsResponse = z.object({
  directEntries: z.int(),
  totalEntries: z.int(),
  descendants: z.array(NotebookDescendant),
});
export type NotebookContentsResponse = z.infer<typeof NotebookContentsResponse>;

export const DeleteNotebookQuery = z.object({
  permanent: z.boolean().default(false),
});
export type DeleteNotebookQuery = z.infer<typeof DeleteNotebookQuery>;

export const EmptyTrashResponse = z.object({
  entries: z.int().min(0),
  notebooks: z.int().min(0),
  done: z.boolean(),
});
export type EmptyTrashResponse = z.infer<typeof EmptyTrashResponse>;

export const BatchRequest = z.object({
  limit: z.int().min(1).max(1000).optional(),
});
export type BatchRequest = z.infer<typeof BatchRequest>;

export const PurgeNotebookResponse = z.object({
  entries: z.int().min(0),
  done: z.boolean(),
});
export type PurgeNotebookResponse = z.infer<typeof PurgeNotebookResponse>;

export const DissolveNotebookResponse = z.object({
  entries: z.int().min(0),
  notebooks: z.int().min(0),
  entriesTo: DocId.nullable(),
});
export type DissolveNotebookResponse = z.infer<typeof DissolveNotebookResponse>;

export const CreateNotebookRequest = z.object({
  title: z.string().min(1).max(1024),
  parentId: DocId.nullable().default(null),
});
export type CreateNotebookRequest = z.infer<typeof CreateNotebookRequest>;

export const UpdateNotebookRequest = z
  .object({
    title: z.string().min(1).max(1024).optional(),
    parentId: DocId.nullable().optional(),
  })
  .refine((body) => body.title !== undefined || 'parentId' in body, {
    message: 'no change was given',
  });
export type UpdateNotebookRequest = z.infer<typeof UpdateNotebookRequest>;

export const PlaceNotebookRequest = z.object({
  parentId: DocId.nullable(),
  order: z.array(DocId).max(10000),
});
export type PlaceNotebookRequest = z.infer<typeof PlaceNotebookRequest>;

export const PlaceEntryRequest = z.object({
  notebookId: DocId,
});
export type PlaceEntryRequest = z.infer<typeof PlaceEntryRequest>;

export const NotebookRefusal = z.enum([
  'no-such-parent',
  'no-such-notebook',
  'too-deep',
  'cycle',
  'system-notebook',
  'would-orphan-entries',
]);
export type NotebookRefusal = z.infer<typeof NotebookRefusal>;
