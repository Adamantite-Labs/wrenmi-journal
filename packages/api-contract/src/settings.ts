import { z } from 'zod';

import { Shortcuts, UpdateShortcuts } from './shortcuts.js';

export const AttachmentMetadataPolicy = z.enum(['keep', 'remove', 'ask']);
export type AttachmentMetadataPolicy = z.infer<typeof AttachmentMetadataPolicy>;

export const ImageOptimisationPolicy = z.enum(['optimise', 'original', 'ask']);
export type ImageOptimisationPolicy = z.infer<typeof ImageOptimisationPolicy>;

export const ImageQualityPreset = z.enum(['high', 'balanced', 'maximum', 'custom']);
export type ImageQualityPreset = z.infer<typeof ImageQualityPreset>;

export const ImageOptimisation = z.object({
  policy: ImageOptimisationPolicy,
  preset: ImageQualityPreset,
  quality: z.number().min(0.3).max(1),
  maxEdge: z.int().min(0).max(20000),
});
export type ImageOptimisation = z.infer<typeof ImageOptimisation>;

export const WebPictureDownload = z.enum(['ask', 'always', 'never']);
export type WebPictureDownload = z.infer<typeof WebPictureDownload>;

export const WebPictures = z.object({
  download: WebPictureDownload,
  preset: ImageQualityPreset,
  quality: z.number().min(0.3).max(1),
  maxEdge: z.int().min(0).max(20000),
});
export type WebPictures = z.infer<typeof WebPictures>;

export const SecurityStance = z.enum(['unsaid', 'everyday', 'careful', 'at-risk']);
export type SecurityStance = z.infer<typeof SecurityStance>;

export const SecurityGuidance = z.object({
  stance: SecurityStance,
  keepPreviousContainer: z.boolean(),
  coverOnBlur: z.boolean(),
  askBeforeOpeningLinks: z.boolean(),
  recoveryWordsOffered: z.boolean(),
});
export type SecurityGuidance = z.infer<typeof SecurityGuidance>;

export const DEFAULT_SECURITY_GUIDANCE: SecurityGuidance = Object.freeze({
  stance: 'unsaid',
  keepPreviousContainer: false,
  coverOnBlur: false,
  askBeforeOpeningLinks: true,
  recoveryWordsOffered: false,
});

export const LockMode = z.enum(['soft', 'hard']);
export type LockMode = z.infer<typeof LockMode>;

export const SoftExpiry = z.enum(['stay', 'hard']);
export type SoftExpiry = z.infer<typeof SoftExpiry>;

export const AutoLock = z.object({
  idleMs: z.int().min(30_000).max(4 * 60 * 60 * 1000),
  blurGraceMs: z.int().min(10_000).max(10 * 60 * 1000),
  mode: LockMode,
  softExpiry: SoftExpiry,
  softExpiryMs: z.int().min(60_000).max(24 * 60 * 60 * 1000),
  quitWhenLocked: z.boolean(),
  quitAfterMs: z.int().min(60_000).max(24 * 60 * 60 * 1000),
});
export type AutoLock = z.infer<typeof AutoLock>;

export const AUTO_LOCK_IDLE_MIN_MS = 30_000;

export const AUTO_LOCK_IDLE_MAX_MS = 4 * 60 * 60 * 1000;

export const AUTO_LOCK_BLUR_MIN_MS = 10_000;

export const AUTO_LOCK_BLUR_MAX_MS = 10 * 60 * 1000;

export const SOFT_EXPIRY_MIN_MS = 60_000;

export const SOFT_EXPIRY_MAX_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_AUTO_LOCK: AutoLock = Object.freeze({
  idleMs: 5 * 60 * 1000,
  blurGraceMs: 5 * 60 * 1000,
  mode: 'soft',
  softExpiry: 'stay',
  softExpiryMs: 30 * 60 * 1000,
  quitWhenLocked: false,
  quitAfterMs: 30 * 60 * 1000,
});

export function effectiveBlurGraceMs(settings: AutoLock): number {
  return Math.min(settings.blurGraceMs, settings.idleMs);
}

export const SpellingLanguage = z.enum(['en-GB', 'en-US']);
export type SpellingLanguage = z.infer<typeof SpellingLanguage>;

export const SpellingWords = z.object({ words: z.array(z.string()) });
export type SpellingWords = z.infer<typeof SpellingWords>;

export const SpellingPatch = z.object({
  add: z.array(z.string().trim().min(1).max(64)).max(100).optional(),
  remove: z.array(z.string().trim().min(1).max(64)).max(10_000).optional(),
});
export type SpellingPatch = z.infer<typeof SpellingPatch>;

export const WRITING_VIEWS = ['normal', 'markdown'] as const;
export const WritingView = z.enum(WRITING_VIEWS);
export type WritingView = z.infer<typeof WritingView>;

export const Writing = z.object({
  autosave: z.boolean(),
  keepVersions: z.boolean(),
  view: WritingView,
  autoplayMainAudio: z.boolean(),
  spellcheck: z.boolean(),
  spellingLanguage: SpellingLanguage,
});
export type Writing = z.infer<typeof Writing>;

export const DEFAULT_WRITING: Writing = Object.freeze({
  autosave: true,
  keepVersions: true,
  view: 'normal',
  autoplayMainAudio: false,
  spellcheck: false,
  spellingLanguage: 'en-GB',
});

export const KEEP_VERSIONS = 20;

export const KEEP_VERSIONS_DAYS = 30;

export const EntrySort = z.enum([
  'created-desc',
  'created-asc',
  'edited-desc',
  'edited-asc',
  'name-asc',
  'name-desc',
]);
export type EntrySort = z.infer<typeof EntrySort>;

export const SIDEBAR_MIN_PX = 240;

export const SIDEBAR_MAX_PX = 560;

export const JOURNAL_WINDOW_MIN_PX = 400;
export const JOURNAL_WINDOW_MAX_PX = 16384;

export const JournalWindow = z.object({
  width: z.int().min(JOURNAL_WINDOW_MIN_PX).max(JOURNAL_WINDOW_MAX_PX),
  height: z.int().min(JOURNAL_WINDOW_MIN_PX).max(JOURNAL_WINDOW_MAX_PX),
});
export type JournalWindow = z.infer<typeof JournalWindow>;

export const EntryLayout = z.enum(['detailed', 'compact']);
export type EntryLayout = z.infer<typeof EntryLayout>;

export const ColourScheme = z.enum(['system', 'light', 'dark', 'mixed']);
export type ColourScheme = z.infer<typeof ColourScheme>;

export const Theme = z.enum(['classic', 'dusk']);
export type Theme = z.infer<typeof Theme>;

export const Tint = z.enum(['none', 'classic', 'graphite', 'tide', 'fern']);
export type Tint = z.infer<typeof Tint>;

export const Typeface = z.enum(['none', 'bricolage', 'gabarito', 'national-park', 'petrona']);
export type Typeface = z.infer<typeof Typeface>;

export const Accent = z.enum(['none', 'orchid', 'classic-blue', 'tide-blue', 'fern-green', 'gunmetal', 'grapefruit', 'bittersweet', 'sunflower', 'grass', 'mint', 'aqua', 'blue-jeans', 'lavender']);
export type Accent = z.infer<typeof Accent>;

export const DateFormat = z.enum(['auto', 'dmy', 'mdy', 'ymd', 'd-mon', 'mon-d']);
export type DateFormat = z.infer<typeof DateFormat>;

export const TimeFormat = z.enum(['auto', 'h12', 'h23']);
export type TimeFormat = z.infer<typeof TimeFormat>;

export const View = z.object({
  entrySort: EntrySort,
  sidebarWidth: z.int().min(SIDEBAR_MIN_PX).max(SIDEBAR_MAX_PX),
  window: JournalWindow.nullable(),
  entryLayout: EntryLayout,
  colourScheme: ColourScheme,
  theme: Theme,
  tint: Tint,
  accent: Accent,
  typeface: Typeface,
  dateFormat: DateFormat,
  timeFormat: TimeFormat,
});
export type View = z.infer<typeof View>;

export const DEFAULT_VIEW: View = Object.freeze({
  entrySort: 'created-desc',
  sidebarWidth: 310,
  window: null,
  entryLayout: 'detailed',
  colourScheme: 'system',
  theme: 'dusk',
  tint: 'graphite',
  accent: 'none',
  typeface: 'none',
  dateFormat: 'auto',
  timeFormat: 'auto',
});

export const TRASH_DAYS_MIN = 1;

export const TRASH_DAYS_MAX = 365;

export const TrashSettings = z.object({
  autoEmpty: z.boolean(),
  days: z.int().min(TRASH_DAYS_MIN).max(TRASH_DAYS_MAX),
});
export type TrashSettings = z.infer<typeof TrashSettings>;

export const DEFAULT_TRASH_SETTINGS: TrashSettings = Object.freeze({ autoEmpty: true, days: 30 });

export const DocumentExportSettings = z.object({ ask: z.boolean() });
export type DocumentExportSettings = z.infer<typeof DocumentExportSettings>;

export const DEFAULT_DOCUMENT_EXPORT: DocumentExportSettings = Object.freeze({ ask: true });

export const BACKUP_REMINDER_DAYS_MIN = 1;
export const BACKUP_REMINDER_DAYS_MAX = 365;

export const BackupSettings = z.object({
  reminderDays: z.int().min(BACKUP_REMINDER_DAYS_MIN).max(BACKUP_REMINDER_DAYS_MAX).nullable(),
  lastAt: z.int().min(0).nullable(),
});
export type BackupSettings = z.infer<typeof BackupSettings>;

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = Object.freeze({ reminderDays: null, lastAt: null });

export const BACKUP_HISTORY = 3;

export const RecentBackup = z.object({
  at: z.int().min(0),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/u).nullable(),
});
export type RecentBackup = z.infer<typeof RecentBackup>;

export const BackupState = BackupSettings.extend({
  since: z.int().min(0).nullable(),
  recent: z.array(RecentBackup).max(BACKUP_HISTORY),
});
export type BackupState = z.infer<typeof BackupState>;

export const SettingsResponse = z.object({
  attachmentMetadataPolicy: AttachmentMetadataPolicy,
  imageOptimisation: ImageOptimisation,
  webPictures: WebPictures,
  guidance: SecurityGuidance,
  autoLock: AutoLock,
  writing: Writing,
  view: View,
  shortcuts: Shortcuts,
  trash: TrashSettings,
  documentExport: DocumentExportSettings,
  backup: BackupState,
  recoveryWordsDue: z.boolean(),
});
export type SettingsResponse = z.infer<typeof SettingsResponse>;

export const UpdateSettingsRequest = z
  .object({
    attachmentMetadataPolicy: AttachmentMetadataPolicy.optional(),
    imageOptimisation: ImageOptimisation.partial().optional(),
    webPictures: WebPictures.partial().optional(),
    guidance: SecurityGuidance.partial().optional(),
    autoLock: AutoLock.partial().optional(),
    writing: Writing.partial().optional(),
    view: View.partial().optional(),
    shortcuts: UpdateShortcuts.optional(),
    trash: TrashSettings.partial().optional(),
    documentExport: DocumentExportSettings.partial().optional(),
    backup: BackupSettings.pick({ reminderDays: true }).partial().optional(),
  })
  .refine((body) => Object.values(body).some((v) => v !== undefined), {
    message: 'no settings were given',
  });
export type UpdateSettingsRequest = z.infer<typeof UpdateSettingsRequest>;

export const QUALITY_PRESETS: Readonly<
  Record<
    Exclude<ImageQualityPreset, 'custom'>,
    { readonly quality: number; readonly maxEdge: number; readonly typicalSaving: string }
  >
> = Object.freeze({
  high: Object.freeze({ quality: 0.92, maxEdge: 3200, typicalSaving: '45–80%' }),
  balanced: Object.freeze({ quality: 0.82, maxEdge: 2048, typicalSaving: '80–95%' }),
  maximum: Object.freeze({ quality: 0.7, maxEdge: 1600, typicalSaving: '90–98%' }),
});

export const DEFAULT_IMAGE_OPTIMISATION: ImageOptimisation = Object.freeze({
  policy: 'optimise',
  preset: 'balanced',
  quality: QUALITY_PRESETS.balanced.quality,
  maxEdge: QUALITY_PRESETS.balanced.maxEdge,
});

export const DEFAULT_WEB_PICTURES: WebPictures = Object.freeze({
  download: 'ask',
  preset: 'maximum',
  quality: QUALITY_PRESETS.maximum.quality,
  maxEdge: QUALITY_PRESETS.maximum.maxEdge,
});

export const ROOM_SAVING_UP_TO_BYTES = 600 * 1024 * 1024;

export function savesRoomByDefault(containerBytes: number): boolean {
  return containerBytes <= ROOM_SAVING_UP_TO_BYTES;
}

export const ROOM_SAVING_DEFAULTS: {
  readonly attachmentMetadataPolicy: AttachmentMetadataPolicy;
  readonly imageOptimisation: ImageOptimisation;
} = Object.freeze({
  attachmentMetadataPolicy: 'remove',
  imageOptimisation: Object.freeze({
    policy: 'optimise',
    preset: 'maximum',
    quality: QUALITY_PRESETS.maximum.quality,
    maxEdge: QUALITY_PRESETS.maximum.maxEdge,
  }),
});

export function resolvedOptimisation(settings: Pick<ImageOptimisation, 'preset' | 'quality' | 'maxEdge'>): {
  readonly quality: number;
  readonly maxEdge: number;
} {
  if (settings.preset === 'custom') {
    return { quality: settings.quality, maxEdge: settings.maxEdge };
  }
  const preset = QUALITY_PRESETS[settings.preset];
  return { quality: preset.quality, maxEdge: preset.maxEdge };
}
