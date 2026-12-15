import { z } from 'zod';

import { DocId } from './common.js';

export const EXPORT_FORMATS = ['markdown', 'json'] as const;

export const ExportRequest = z
  .object({
    password: z.string().min(1).max(1024),
    keyPin: z.string().min(4).max(63).optional(),
    destination: z.string().min(1).max(4096),
    format: z.enum(EXPORT_FORMATS),
    encrypted: z.boolean().default(true),
    acknowledgedPlaintext: z.boolean().default(false),
    packaging: z.enum(['zip', 'folder']).default('zip'),
    zipPassphrase: z.string().min(24).max(256).optional(),
    notebookId: DocId.optional(),
  })
  .refine((value) => value.encrypted || value.acknowledgedPlaintext, {
    message: 'a plaintext export must be acknowledged',
    path: ['acknowledgedPlaintext'],
  })
  .refine((value) => value.zipPassphrase !== value.password, {
    message: 'an export lock must not be the password that opens this journal',
    path: ['zipPassphrase'],
  })
  .refine(
    (value) =>
      value.zipPassphrase === undefined || (!value.encrypted && value.packaging === 'zip'),
    {
      message: 'only a readable zip carries a lock',
      path: ['zipPassphrase'],
    },
  );

export const ExportResponse = z.object({
  files: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  encrypted: z.boolean(),
  locked: z.boolean().default(false),
  linksOut: z.number().int().nonnegative().optional(),
});

export type ExportResponse = z.infer<typeof ExportResponse>;

export const ExportLockResponse = z.object({
  passphrase: z.string().min(24).max(256),
});

export type ExportLockResponse = z.infer<typeof ExportLockResponse>;
