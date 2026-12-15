import { z } from 'zod';

export const APP_NAME = 'Wrenmi Journal';
export const AN_APP_NAME = 'a Wrenmi Journal';

export const ErrorCode = z.enum([
  'INVALID_CREDENTIALS',
  'VAULT_LOCKED',
  'CONTAINER_IN_USE',
  'NOT_FOUND',
  'INVALID_REQUEST',
  'VAULT_UNLOCKED',
  'CREATE_FAILED',
  'FILE_EXISTS',
  'FOLDER_MISSING',
  'CANNOT_WRITE',
  'DISK_FULL',
  'ADDON_OUT_OF_DATE',
  'RESIZE_FAILED',
  'NEWER_JOURNAL',
  'READ_ONLY',
  'BACKUP_RUNNING',
  'INSUFFICIENT_SPACE',
  'FILE_TOO_LARGE',
  'CONTAINER_IN_USE',
  'ROTATION_NO_HEADROOM',
  'ATTACHMENT_TOO_LARGE',
  'COMPACT_NO_HEADROOM',
  'ARCHIVE_DID_NOT_OPEN',
  'NOT_AN_EXPORT',
  'IMPORT_SOURCE_LOCKED',
  'IMPORT_PASSPHRASE_WRONG',
  'IMPORT_TOO_LARGE',
  'IMPORT_REVIEW_GONE',
  'IMPORT_WRONG_SOURCE',
  'IMPORT_OUT_OF_BOUNDS',
  'NOTEBOOK_REFUSED',
  'FIELD_REFUSED',
  'PIN_REFUSED',
  'NO_KEY',
  'KEY_ACCESS_REFUSED',
  'KEY_ALREADY_ADDED',
  'CONFIRM_KEY_AGAIN',
  'KEY_LIMIT',
  'KEY_PIN_REQUIRED',
  'KEY_PIN_INVALID',
  'KEY_PIN_BLOCKED',
  'KEY_NOT_TOUCHED',
  'KEY_ASKS_PIN_NOW',
  'KEY_FAILED',
  'PASSWORD_IN_USE',
  'KEY_NOT_PRESENT',
  'SEVERAL_KEYS',
  'INTERNAL',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ApiError = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
  }),
});
export type ApiError = z.infer<typeof ApiError>;

export const SessionHandle = z.string().length(64).regex(/^[0-9a-f]+$/);
export type SessionHandle = z.infer<typeof SessionHandle>;

export const DocId = z.string().length(32).regex(/^[0-9a-f]+$/);
export type DocId = z.infer<typeof DocId>;

export const Cursor = z.string().min(1).max(256);

export const Pagination = z.object({
  cursor: Cursor.optional(),
  limit: z.int().min(1).max(200).default(50),
});
export type Pagination = z.infer<typeof Pagination>;
