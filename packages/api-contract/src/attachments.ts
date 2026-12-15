import { z } from 'zod';

export const BlobId = z.string().length(32).regex(/^[0-9a-f]+$/);
export type BlobId = z.infer<typeof BlobId>;

export const MediaType = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z]+\/[a-z0-9.+-]+$/i, 'must look like type/subtype');

export const AttachmentData = z.string().base64().max(40 * 1024 * 1024);

export const MAX_UPLOAD_FILE_BYTES = 30 * 1024 * 1024;

export const CreateAttachmentRequest = z.object({
  mediaType: MediaType,
  data: AttachmentData,
  metadataPolicy: z.enum(['keep', 'remove']).optional(),
  name: z.string().max(1024).optional(),
  storedAs: z.enum(['as-supplied', 'high', 'balanced', 'maximum', 'custom']).optional(),
  source: z.object({ kind: z.literal('web'), address: z.string().url().max(2048) }).optional(),
});
export type CreateAttachmentRequest = z.infer<typeof CreateAttachmentRequest>;

export const AttachmentDetails = z.object({
  description: z.string().max(2000).nullable(),
  tags: z.array(z.string().max(128)).max(64),
  source: z.object({ kind: z.literal('web'), address: z.string().max(2048), savedAt: z.int().nonnegative() }).nullable(),
});
export type AttachmentDetails = z.infer<typeof AttachmentDetails>;

export const SetAttachmentDetailsRequest = z.object({
  description: z.string().max(2000).nullable().optional(),
  tags: z.array(z.string().max(128)).max(64).optional(),
});
export type SetAttachmentDetailsRequest = z.infer<typeof SetAttachmentDetailsRequest>;

export const AttachmentSummary = z.object({
  blobId: BlobId,
  mediaType: MediaType,
  byteLength: z.int(),
});
export type AttachmentSummary = z.infer<typeof AttachmentSummary>;

export const AttachmentAbout = AttachmentSummary.extend({
  name: z.string().nullable(),
  details: AttachmentDetails.optional(),
  createdAt: z.number().int().nonnegative().optional(),
});
export type AttachmentAbout = z.infer<typeof AttachmentAbout>;

export const RenameAttachmentRequest = z.object({
  name: z.string().max(1024).nullable(),
});
export type RenameAttachmentRequest = z.infer<typeof RenameAttachmentRequest>;

export const RenameAttachmentResponse = z.object({
  name: z.string().nullable(),
});
export type RenameAttachmentResponse = z.infer<typeof RenameAttachmentResponse>;

export const AttachmentResponse = AttachmentSummary.extend({
  data: AttachmentData,
  storedAs: z.enum(['unknown', 'as-supplied', 'high', 'balanced', 'maximum', 'custom']),
});
export type AttachmentResponse = z.infer<typeof AttachmentResponse>;

export const AttachmentScrub = z.object({
  policy: z.enum(['keep', 'remove']),
  scrubbed: z.boolean(),
  recognised: z.boolean(),
  removedBytes: z.int(),
});
export type AttachmentScrub = z.infer<typeof AttachmentScrub>;

export const CreateAttachmentResponse = AttachmentSummary.extend({
  metadata: AttachmentScrub,
});
export type CreateAttachmentResponse = z.infer<typeof CreateAttachmentResponse>;

export const StoredAs = z.enum(['unknown', 'as-supplied', 'high', 'balanced', 'maximum', 'custom']);
export type StoredAs = z.infer<typeof StoredAs>;

export const MetadataState = z.enum(['unknown', 'present', 'clean', 'unreadable', 'unsupported']);
export type MetadataState = z.infer<typeof MetadataState>;

export const StoredAttachment = z.object({
  blobId: BlobId,
  mediaType: MediaType,
  byteLength: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  storedAs: StoredAs,
  metadata: MetadataState,
  name: z.string().nullable(),
  details: AttachmentDetails.optional(),
  storedBytes: z.number().int().nonnegative().optional(),
  repackSavesBytes: z.number().int().nonnegative().optional(),
  references: z.number().int().nonnegative(),
});
export type StoredAttachment = z.infer<typeof StoredAttachment>;

export const RepackAttachmentsRequest = z.object({ limit: z.number().int().min(1).max(200) });
export type RepackAttachmentsRequest = z.infer<typeof RepackAttachmentsRequest>;

export const RepackAttachmentsResponse = z.object({
  repacked: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
});
export type RepackAttachmentsResponse = z.infer<typeof RepackAttachmentsResponse>;

export const MissingAttachment = z.object({
  blobId: BlobId,
  entries: z.array(z.object({ docId: BlobId, title: z.string() })),
});
export type MissingAttachment = z.infer<typeof MissingAttachment>;

export const AttachmentEntriesResponse = z.object({
  entries: z.array(z.object({ docId: BlobId, title: z.string(), trashed: z.boolean() })),
});
export type AttachmentEntriesResponse = z.infer<typeof AttachmentEntriesResponse>;

export const StoredAttachmentsResponse = z.object({
  attachments: z.array(StoredAttachment),
  missing: z.array(MissingAttachment),
  totalBytes: z.number().int().nonnegative(),
});
export type StoredAttachmentsResponse = z.infer<typeof StoredAttachmentsResponse>;

export const DeleteAttachmentsRequest = z.object({
  blobIds: z.array(BlobId).min(1).max(500),
});
export type DeleteAttachmentsRequest = z.infer<typeof DeleteAttachmentsRequest>;

export const DeleteAttachmentsResponse = z.object({
  deleted: z.array(BlobId),
  stillReferenced: z.array(BlobId),
  freedBytes: z.number().int().nonnegative(),
  entriesChanged: z.number().int().nonnegative(),
});
export type DeleteAttachmentsResponse = z.infer<typeof DeleteAttachmentsResponse>;

export const ScrubAttachmentsRequest = z.object({
  blobIds: z.array(BlobId).min(1).max(500),
});
export type ScrubAttachmentsRequest = z.infer<typeof ScrubAttachmentsRequest>;

export const ScrubbedAttachment = z.object({
  was: BlobId,
  now: BlobId,
  removedBytes: z.number().int().nonnegative(),
  entriesChanged: z.number().int().nonnegative(),
  outcome: z.enum(['scrubbed', 'nothing-to-remove', 'unrecognised', 'failed']),
});
export type ScrubbedAttachment = z.infer<typeof ScrubbedAttachment>;

export const ScrubAttachmentsResponse = z.object({
  files: z.array(ScrubbedAttachment),
  removedBytes: z.number().int().nonnegative(),
  entriesChanged: z.number().int().nonnegative(),
});
export type ScrubAttachmentsResponse = z.infer<typeof ScrubAttachmentsResponse>;

export const ReplaceAttachmentRequest = z.object({
  blobId: BlobId,
  data: AttachmentData,
  mediaType: MediaType,
  storedAs: z.enum(['high', 'balanced', 'maximum', 'custom', 'as-supplied']),
  metadataPolicy: z.enum(['keep', 'remove']).optional(),
});
export type ReplaceAttachmentRequest = z.infer<typeof ReplaceAttachmentRequest>;

export const ReplaceAttachmentResponse = z.object({
  was: BlobId,
  now: BlobId,
  beforeBytes: z.number().int().nonnegative(),
  afterBytes: z.number().int().nonnegative(),
  entriesChanged: z.number().int().nonnegative(),
  metadata: AttachmentScrub.optional(),
});
export type ReplaceAttachmentResponse = z.infer<typeof ReplaceAttachmentResponse>;

export const ImageMetadataDetail = z.object({
  id: z.string().min(1).max(64),
  group: z.enum(['description', 'when', 'camera', 'location', 'other']),
  label: z.string(),
  value: z.string(),
  kind: z.enum(['text', 'date', 'integer', 'number', 'location', 'fixed']),
  edit: z.string().optional(),
});
export type ImageMetadataDetail = z.infer<typeof ImageMetadataDetail>;

export const ImageMetadataResponse = z.object({
  readable: z.boolean(),
  details: z.array(ImageMetadataDetail),
});
export type ImageMetadataResponse = z.infer<typeof ImageMetadataResponse>;

export const ChangeImageMetadataRequest = z.union([
  z.object({ id: z.string().min(1).max(64), value: z.string().min(1).max(2000) }).strict(),
  z.object({ id: z.string().min(1).max(64), remove: z.literal(true) }).strict(),
]);
export type ChangeImageMetadataRequest = z.infer<typeof ChangeImageMetadataRequest>;

export const ChangeImageMetadataResponse = z.object({
  outcome: z.enum(['changed', 'unchanged', 'invalid-value', 'not-editable', 'not-found', 'unreadable', 'too-large']),
  was: BlobId,
  now: BlobId,
  entriesChanged: z.number().int().nonnegative(),
  details: z.array(ImageMetadataDetail),
});
export type ChangeImageMetadataResponse = z.infer<typeof ChangeImageMetadataResponse>;
