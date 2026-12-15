import { z } from 'zod';

export const SizePresetInfo = z.object({
  id: z.string(),
  displayName: z.string(),
  detail: z.string(),
  containerBytes: z.number().int().positive(),
  perVaultBytes: z.number().int().nonnegative(),
  textEntries: z.number().int().nonnegative(),
  photographsOriginal: z.number().int().nonnegative(),
  photographsDownscaled: z.number().int().nonnegative(),
});
export type SizePresetInfo = z.infer<typeof SizePresetInfo>;

export const CustomSizeInfo = SizePresetInfo.pick({
  containerBytes: true,
  perVaultBytes: true,
  textEntries: true,
  photographsOriginal: true,
  photographsDownscaled: true,
});
export type CustomSizeInfo = z.infer<typeof CustomSizeInfo>;

export const CreationOptionsResponse = z.object({
  presets: z.array(SizePresetInfo),
  defaultPresetId: z.string(),
  customSizes: z.array(CustomSizeInfo),
  maxVaults: z.number().int().positive(),
  suggestedNames: z.array(z.string()),
});
export type CreationOptionsResponse = z.infer<typeof CreationOptionsResponse>;

export const NameAdviceRequest = z.object({
  name: z.string().min(1),
});
export type NameAdviceRequest = z.infer<typeof NameAdviceRequest>;

export const NameAdviceResponse = z.object({
  verdict: z.enum(['ok', 'claims-a-format', 'has-an-extension']),
  extension: z.string().optional(),
  message: z.string(),
});
export type NameAdviceResponse = z.infer<typeof NameAdviceResponse>;

export const DestinationCheckRequest = z.object({
  path: z.string().min(1),
  containerBytes: z.number().int().positive(),
  kind: z.enum(['container', 'file', 'folder']).optional(),
});
export type DestinationCheckRequest = z.infer<typeof DestinationCheckRequest>;

export const DestinationCheckResponse = z.object({
  verdict: z.enum(['ok', 'exists', 'no-room', 'unwritable', 'not-empty', 'too-large']),
  fileLimitBytes: z.number().int().positive().nullable().optional(),
  freeBytes: z.number().int().nonnegative().nullable(),
  neededBytes: z.number().int().positive(),
});
export type DestinationCheckResponse = z.infer<typeof DestinationCheckResponse>;

// What keeps earlier versions of the files in a folder, where that can be told from the folder alone.
export const KeptBy = z.enum([
  'dropbox',
  'onedrive',
  'icloud-drive',
  'google-drive',
  'box',
  'proton-drive',
  'nextcloud',
  'syncthing',
  'cloud-drive',
  'snapshots',
]);
export type KeptBy = z.infer<typeof KeptBy>;

export const KeptCopiesRequest = z.object({
  path: z.string().min(1),
});
export type KeptCopiesRequest = z.infer<typeof KeptCopiesRequest>;

export const KeptCopiesResponse = z.object({
  keptBy: KeptBy.nullable(),
});
export type KeptCopiesResponse = z.infer<typeof KeptCopiesResponse>;

export const CreationDraftJournal = z.object({ journal: z.int().min(0).max(2) });
export type CreationDraftJournal = z.infer<typeof CreationDraftJournal>;

export const CreationDraftKeyRequest = CreationDraftJournal.extend({ keyPin: z.string().min(4).max(63).optional() });
export type CreationDraftKeyRequest = z.infer<typeof CreationDraftKeyRequest>;

export const CreateContainerRequest = z.object({
  path: z.string().min(1),
  passwords: z.array(z.string().min(1)).min(1).max(3),
  withKey: z.array(z.boolean()).min(1).max(3).optional(),
  keyFrom: z.array(z.int().min(0).max(2).nullable()).max(3).optional(),
  keyNames: z.array(z.string().trim().min(1).max(40).nullable()).max(3).optional(),
  recoveryWords: z.array(z.boolean()).min(1).max(3).optional(),
  wordsFrom: z.array(z.int().min(0).max(2).nullable()).max(3).optional(),
  presetId: z.string().optional(),
  containerBytes: z.number().int().positive().optional(),
});
export type CreateContainerRequest = z.infer<typeof CreateContainerRequest>;

export const CreateContainerResponse = z.object({
  path: z.string(),
  perVaultBytes: z.number().int().nonnegative(),
  containerBytes: z.number().int().positive(),
  textEntries: z.number().int().nonnegative(),
  vaultCount: z.number().int().positive(),
  recoveryWords: z.array(z.string().nullable()).max(3).optional(),
});
export type CreateContainerResponse = z.infer<typeof CreateContainerResponse>;

export const CreationProgressResponse = z.object({
  running: z.boolean(),
  phase: z.enum(['writing', 'sealing']),
  fraction: z.number(),
  vaultsSealed: z.number().int().nonnegative(),
  vaultCount: z.number().int().nonnegative(),
  waitingForTouch: z.boolean().optional(),
});
export type CreationProgressResponse = z.infer<typeof CreationProgressResponse>;
