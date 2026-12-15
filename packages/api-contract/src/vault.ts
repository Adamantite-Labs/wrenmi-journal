import { z } from 'zod';
import { SessionHandle } from './common.js';

export const VaultStatus = z.enum(['locked', 'unlocked']);
export type VaultStatus = z.infer<typeof VaultStatus>;

export const VaultStatusResponse = z.object({
  status: VaultStatus,
  readOnly: z.literal(true).optional(),
  thisVersion: z.string().max(32).optional(),
  needsVersion: z.string().max(32).optional(),
});
export type VaultStatusResponse = z.infer<typeof VaultStatusResponse>;

export const DiagnosticsResponse = z.object({
  text: z.string().max(64 * 1024),
  failures: z.int().min(0),
});
export type DiagnosticsResponse = z.infer<typeof DiagnosticsResponse>;

export const KeyPin = z.string().min(4).max(63);

export const UnlockRequest = z.object({
  path: z.string().min(1),
  password: z.string().min(1).optional(),
  keyPin: KeyPin.optional(),
  useKey: z.literal(true).optional(),
  recoveryWords: z.string().min(1).max(1024).optional(),
}).refine((r) => (r.password === undefined) !== (r.recoveryWords === undefined), {
  message: 'a password or the recovery words, not both',
});
export type UnlockRequest = z.infer<typeof UnlockRequest>;

export const UnlockProgressResponse = z.object({
  waitingForTouch: z.boolean(),
  keyPin: z.enum(['unasked', 'accepted', 'refused']).optional(),
  touch: z.union([z.literal(1), z.literal(2)]).optional(),
});
export type UnlockProgressResponse = z.infer<typeof UnlockProgressResponse>;

export const UnlockResponse = z.object({
  session: SessionHandle,
  readOnly: z.literal(true).optional(),
  thisVersion: z.string().max(32).optional(),
  needsVersion: z.string().max(32).optional(),
  recovered: z.literal(true).optional(),
});
export type UnlockResponse = z.infer<typeof UnlockResponse>;

export const ChangePasswordRequest = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(1),
  keyPin: KeyPin.optional(),
});
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequest>;

export const ReleaseBackupRequest = z.object({
  copied: z.boolean(),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/u).optional(),
});
export type ReleaseBackupRequest = z.infer<typeof ReleaseBackupRequest>;

export const VerifyPasswordRequest = z.object({
  password: z.string().min(1).max(1024),
  keyPin: KeyPin.optional(),
  forNewKey: z.boolean().optional(),
});
export type VerifyPasswordRequest = z.infer<typeof VerifyPasswordRequest>;

export const RotateKeysRequest = z.object({
  password: z.string().min(1),
  keyPin: KeyPin.optional(),
});
export type RotateKeysRequest = z.infer<typeof RotateKeysRequest>;

export const VaultUsageResponse = z.object({
  usedBytes: z.number().int().nonnegative(),
  regionBytes: z.number().int().nonnegative(),
  headroomBytes: z.number().int().nonnegative(),
  headroomTextEntries: z.number().int().nonnegative(),
  fraction: z.number(),
  warn: z.boolean(),
  full: z.boolean(),
  maxAttachmentBytes: z.number().int().nonnegative(),
  reclaimableBytes: z.number().int().nonnegative(),
  sizeOptions: z.array(
    z.object({
      nominalBytes: z.number().int().positive(),
      perVaultBytes: z.number().int().nonnegative(),
      textEntries: z.number().int().nonnegative(),
      photographsOriginal: z.number().int().nonnegative(),
      photographsDownscaled: z.number().int().nonnegative(),
    }),
  ),
  current: z.object({
    containerBytes: z.number().int().positive(),
    perVaultBytes: z.number().int().nonnegative(),
    textEntries: z.number().int().nonnegative(),
    photographsDownscaled: z.number().int().nonnegative(),
    savesRoom: z.boolean(),
    picturesFollowSize: z.boolean(),
  }),
  nextSize: z.object({
    nominalBytes: z.number().int().positive(),
    perVaultBytes: z.number().int().nonnegative(),
    textEntries: z.number().int().nonnegative(),
  }),
});
export type VaultUsageResponse = z.infer<typeof VaultUsageResponse>;

export const ResizeRequest = z.object({
  targetBytes: z.number().int().positive().optional(),
  password: z.string().min(1),
  keyPin: KeyPin.optional(),
});
export type ResizeRequest = z.infer<typeof ResizeRequest>;

export const ResizeResponse = z.object({
  perVaultBytes: z.number().int().nonnegative(),
  textEntries: z.number().int().nonnegative(),
  containerBytes: z.number().int().positive(),
  addedBytes: z.number().int().positive(),
  keptPrevious: z.boolean(),
});
export type ResizeResponse = z.infer<typeof ResizeResponse>;

export const CompactResponse = z.object({
  beforeBytes: z.number().int().nonnegative(),
  afterBytes: z.number().int().nonnegative(),
  reclaimedBytes: z.number().int().nonnegative(),
  usage: VaultUsageResponse,
});
export type CompactResponse = z.infer<typeof CompactResponse>;

export const VerifyProblem = z.object({
  kind: z.enum([
    'metadata-copy',
    'page1-header',
    'database',
    'entry-title',
    'entry-body',
    'entry-version',
    'tag',
    'tag-fingerprint',
    'notebook-title',
    'notebook-position',
    'field-definition',
    'pin-list',
    'icon-list',
    'spelling-list',
    'key-names',
    'attachment-key',
    'attachment-type',
    'attachment-name',
    'attachment-chunk',
    'attachment-length',
    'table',
  ]),
  id: z.string().optional(),
  entries: z.array(z.string()).optional(),
  detail: z.string(),
});
export type VerifyProblem = z.infer<typeof VerifyProblem>;

export const VerifyResponse = z.object({
  healthy: z.boolean(),
  checked: z.object({
    pages: z.number().int().nonnegative(),
    entries: z.number().int().nonnegative(),
    tags: z.number().int().nonnegative(),
    notebooks: z.number().int().nonnegative(),
    fields: z.number().int().nonnegative(),
    attachments: z.number().int().nonnegative(),
    chunks: z.number().int().nonnegative(),
  }),
  problems: z.array(VerifyProblem),
});
export type VerifyResponse = z.infer<typeof VerifyResponse>;

export const RESET_PHRASE = 'RESET JOURNAL';
export const DELETE_PHRASE = 'DELETE JOURNAL';

export const phraseFor = (erase: boolean): string => (erase ? DELETE_PHRASE : RESET_PHRASE);

export const DestroyVaultRequest = z.object({
  password: z.string().min(1).max(1024),
  phrase: z.string(),
  acknowledged: z.literal(true),
  newPassword: z.string().min(1).max(1024).optional(),
  erase: z.literal(true).optional(),
  keyPin: KeyPin.optional(),
}).refine((r) => r.erase === undefined || r.newPassword === undefined, {
  message: 'an erased journal has no password to change',
});
export type DestroyVaultRequest = z.infer<typeof DestroyVaultRequest>;

export const DestroyVaultResponse = z.object({
  passwordChanged: z.boolean(),
  erased: z.boolean(),
  keysKept: z.number().int().min(0),
});
export type DestroyVaultResponse = z.infer<typeof DestroyVaultResponse>;

export const SecurityKey = z.object({
  id: z.number().int().min(0).max(7),
  addedAt: z.number().int().min(0),
  touchOnly: z.boolean(),
  name: z.string().min(1).max(40).optional(),
});
export type SecurityKey = z.infer<typeof SecurityKey>;

export const SecurityKeysResponse = z.object({
  keys: z.array(SecurityKey).max(3),
  recoveryWords: z.boolean(),
  present: z
    .object({
      product: z.string(),
      pinSet: z.boolean(),
      alwaysUv: z.boolean(),
      canSkipPin: z.boolean(),
      model: z.string().max(32),
      alreadyAdded: z.boolean(),
    })
    .nullable(),
  several: z.boolean().optional(),
});
export type SecurityKeysResponse = z.infer<typeof SecurityKeysResponse>;

export const PresentKeyResponse = z.object({
  present: z
    .object({ product: z.string(), pinSet: z.boolean(), alwaysUv: z.boolean(), canSkipPin: z.boolean(), model: z.string().max(32) })
    .nullable(),
  several: z.boolean().optional(),
});
export type PresentKeyResponse = z.infer<typeof PresentKeyResponse>;

export const RecoveryWordsRequest = z.object({
  password: z.string().min(1).max(1024),
  keyPin: KeyPin.optional(),
  fromDraft: z.boolean().optional(),
});
export type RecoveryWordsRequest = z.infer<typeof RecoveryWordsRequest>;

export const RecoveryWordsResponse = z.object({ words: z.string() });
export type RecoveryWordsResponse = z.infer<typeof RecoveryWordsResponse>;

export const RecoveredPasswordRequest = z.object({ newPassword: z.string().min(1).max(1024) });
export type RecoveredPasswordRequest = z.infer<typeof RecoveredPasswordRequest>;

export const PrepareSecurityKeyRequest = z.object({
  keyPin: KeyPin.optional(),
});
export type PrepareSecurityKeyRequest = z.infer<typeof PrepareSecurityKeyRequest>;

export const CheckSecurityKeyRequest = z.object({ keyPin: KeyPin.optional() });
export type CheckSecurityKeyRequest = z.infer<typeof CheckSecurityKeyRequest>;

export const AddSecurityKeyRequest = z.object({
  password: z.string().min(1).max(1024),
  keyPin: KeyPin.optional(),
  name: z.string().max(40).optional(),
  thenAnother: z.boolean().optional(),
});
export type AddSecurityKeyRequest = z.infer<typeof AddSecurityKeyRequest>;

export const NameSecurityKeyRequest = z.object({
  id: z.number().int().min(0).max(7),
  name: z.string().max(40),
});
export type NameSecurityKeyRequest = z.infer<typeof NameSecurityKeyRequest>;

export const RemoveSecurityKeyRequest = z.object({
  password: z.string().min(1).max(1024),
  id: z.number().int().min(0).max(7),
  keyPin: KeyPin.optional(),
});
export type RemoveSecurityKeyRequest = z.infer<typeof RemoveSecurityKeyRequest>;

export const SecurityKeyTouchOnlyRequest = z.object({
  password: z.string().min(1).max(1024),
  id: z.number().int().min(0).max(7),
  touchOnly: z.boolean(),
  keyPin: KeyPin.optional(),
});
export type SecurityKeyTouchOnlyRequest = z.infer<typeof SecurityKeyTouchOnlyRequest>;

export const RemoveSecurityKeyResponse = SecurityKeysResponse.extend({
  passwordAdded: z.boolean(),
});
export type RemoveSecurityKeyResponse = z.infer<typeof RemoveSecurityKeyResponse>;
