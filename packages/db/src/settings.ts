import type { SqlDriver } from './driver.js';
import { META_KEYS } from './schema.js';

export type AttachmentMetadataPolicy = 'keep' | 'remove' | 'ask';

export const ATTACHMENT_METADATA_POLICIES: readonly AttachmentMetadataPolicy[] = Object.freeze([
  'keep',
  'remove',
  'ask',
]);

export const DEFAULT_ATTACHMENT_METADATA_POLICY: AttachmentMetadataPolicy = 'remove';

const decoder = new TextDecoder();
const encoder = new TextEncoder();

function isPolicy(value: string): value is AttachmentMetadataPolicy {
  return (ATTACHMENT_METADATA_POLICIES as readonly string[]).includes(value);
}

// `unset` is what applies while the person has chosen nothing: no row is written for it.
export function readAttachmentMetadataPolicy(
  db: SqlDriver,
  unset: AttachmentMetadataPolicy = DEFAULT_ATTACHMENT_METADATA_POLICY,
): AttachmentMetadataPolicy {
  const value = db.query('SELECT value FROM meta WHERE key = ?', [
    META_KEYS.attachmentMetadataPolicy,
  ])[0]?.[0];
  if (!(value instanceof Uint8Array)) return unset;
  const text = decoder.decode(value);
  return isPolicy(text) ? text : unset;
}

export function writeAttachmentMetadataPolicy(
  db: SqlDriver,
  policy: AttachmentMetadataPolicy,
): void {
  db.run(
    'INSERT INTO meta (key, value) VALUES (?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEYS.attachmentMetadataPolicy, encoder.encode(policy)],
  );
}

export type ImageOptimisationPolicy = 'optimise' | 'original' | 'ask';
export type ImageQualityPreset = 'high' | 'balanced' | 'maximum' | 'custom';

export interface ImageOptimisation {
  readonly policy: ImageOptimisationPolicy;
  readonly preset: ImageQualityPreset;
  readonly quality: number;
  readonly maxEdge: number;
}

export const IMAGE_OPTIMISATION_POLICIES: readonly ImageOptimisationPolicy[] = Object.freeze([
  'optimise',
  'original',
  'ask',
]);
export const IMAGE_QUALITY_PRESETS: readonly ImageQualityPreset[] = Object.freeze([
  'high',
  'balanced',
  'maximum',
  'custom',
]);

export const DEFAULT_IMAGE_OPTIMISATION: ImageOptimisation = Object.freeze({
  policy: 'optimise',
  preset: 'balanced',
  quality: 0.82,
  maxEdge: 2048,
});

// The parts of the setting the person has chosen; the row holds nothing else.
function chosenImageOptimisation(db: SqlDriver): Partial<ImageOptimisation> {
  const value = db.query('SELECT value FROM meta WHERE key = ?', [
    META_KEYS.imageOptimisation,
  ])[0]?.[0];
  if (!(value instanceof Uint8Array)) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(value));
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null) return {};
  const row = parsed as Record<string, unknown>;

  const policy = row['policy'];
  const preset = row['preset'];
  const quality = row['quality'];
  const maxEdge = row['maxEdge'];
  return {
    ...((IMAGE_OPTIMISATION_POLICIES as readonly unknown[]).includes(policy)
      ? { policy: policy as ImageOptimisationPolicy }
      : {}),
    ...((IMAGE_QUALITY_PRESETS as readonly unknown[]).includes(preset)
      ? { preset: preset as ImageQualityPreset }
      : {}),
    ...(typeof quality === 'number' && quality >= 0.3 && quality <= 1 ? { quality } : {}),
    ...(typeof maxEdge === 'number' && Number.isInteger(maxEdge) && maxEdge >= 0 && maxEdge <= 20000
      ? { maxEdge }
      : {}),
  };
}

export function readImageOptimisation(
  db: SqlDriver,
  unset: ImageOptimisation = DEFAULT_IMAGE_OPTIMISATION,
): ImageOptimisation {
  return { ...unset, ...chosenImageOptimisation(db) };
}

export function writeImageOptimisation(
  db: SqlDriver,
  patch: Partial<Record<keyof ImageOptimisation, unknown>>,
  unset: ImageOptimisation = DEFAULT_IMAGE_OPTIMISATION,
): ImageOptimisation {
  const given = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as Partial<ImageOptimisation>;
  const chosen = { ...chosenImageOptimisation(db), ...given };
  db.run(
    'INSERT INTO meta (key, value) VALUES (?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEYS.imageOptimisation, encoder.encode(JSON.stringify(chosen))],
  );
  return { ...unset, ...chosen };
}

export type WebPictureDownload = 'ask' | 'always' | 'never';

export interface WebPictures {
  readonly download: WebPictureDownload;
  readonly preset: ImageQualityPreset;
  readonly quality: number;
  readonly maxEdge: number;
}

export const WEB_PICTURE_DOWNLOADS: readonly WebPictureDownload[] = Object.freeze([
  'ask',
  'always',
  'never',
]);

export const DEFAULT_WEB_PICTURES: WebPictures = Object.freeze({
  download: 'ask',
  preset: 'maximum',
  quality: 0.7,
  maxEdge: 1600,
});

export function readWebPictures(db: SqlDriver): WebPictures {
  const value = db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.webPictures])[0]?.[0];
  if (!(value instanceof Uint8Array)) return DEFAULT_WEB_PICTURES;

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(value));
  } catch {
    return DEFAULT_WEB_PICTURES;
  }
  if (typeof parsed !== 'object' || parsed === null) return DEFAULT_WEB_PICTURES;
  const row = parsed as Record<string, unknown>;

  const download = row['download'];
  const preset = row['preset'];
  const quality = row['quality'];
  const maxEdge = row['maxEdge'];
  return {
    download: (WEB_PICTURE_DOWNLOADS as readonly unknown[]).includes(download)
      ? (download as WebPictureDownload)
      : DEFAULT_WEB_PICTURES.download,
    preset: (IMAGE_QUALITY_PRESETS as readonly unknown[]).includes(preset)
      ? (preset as ImageQualityPreset)
      : DEFAULT_WEB_PICTURES.preset,
    quality:
      typeof quality === 'number' && quality >= 0.3 && quality <= 1
        ? quality
        : DEFAULT_WEB_PICTURES.quality,
    maxEdge:
      typeof maxEdge === 'number' && Number.isInteger(maxEdge) && maxEdge >= 0 && maxEdge <= 20000
        ? maxEdge
        : DEFAULT_WEB_PICTURES.maxEdge,
  };
}

export function writeWebPictures(
  db: SqlDriver,
  patch: Partial<Record<keyof WebPictures, unknown>>,
): WebPictures {
  const given = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as Partial<WebPictures>;
  const next: WebPictures = { ...readWebPictures(db), ...given };
  db.run(
    'INSERT INTO meta (key, value) VALUES (?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEYS.webPictures, encoder.encode(JSON.stringify(next))],
  );
  return next;
}

export type SecurityStance = 'unsaid' | 'everyday' | 'careful' | 'at-risk';

export const SECURITY_STANCES: readonly SecurityStance[] = Object.freeze([
  'unsaid',
  'everyday',
  'careful',
  'at-risk',
]);

export interface SecurityGuidance {
  readonly stance: SecurityStance;
  readonly keepPreviousContainer: boolean;
  readonly coverOnBlur: boolean;
  readonly askBeforeOpeningLinks: boolean;
  readonly recoveryWordsOffered: boolean;
}

export const DEFAULT_SECURITY_GUIDANCE: SecurityGuidance = Object.freeze({
  stance: 'unsaid',
  keepPreviousContainer: false,
  coverOnBlur: false,
  askBeforeOpeningLinks: true,
  recoveryWordsOffered: false,
});

export function readSecurityGuidance(db: SqlDriver): SecurityGuidance {
  const value = db.query('SELECT value FROM meta WHERE key = ?', [
    META_KEYS.securityGuidance,
  ])[0]?.[0];
  if (!(value instanceof Uint8Array)) return DEFAULT_SECURITY_GUIDANCE;

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(value));
  } catch {
    return DEFAULT_SECURITY_GUIDANCE;
  }
  if (typeof parsed !== 'object' || parsed === null) return DEFAULT_SECURITY_GUIDANCE;
  const row = parsed as Record<string, unknown>;

  const stance = row['stance'];
  const keep = row['keepPreviousContainer'];
  const cover = row['coverOnBlur'];
  const ask = row['askBeforeOpeningLinks'];
  const offered = row['recoveryWordsOffered'];
  return {
    stance: (SECURITY_STANCES as readonly unknown[]).includes(stance)
      ? (stance as SecurityStance)
      : DEFAULT_SECURITY_GUIDANCE.stance,
    keepPreviousContainer:
      typeof keep === 'boolean' ? keep : DEFAULT_SECURITY_GUIDANCE.keepPreviousContainer,
    coverOnBlur: typeof cover === 'boolean' ? cover : DEFAULT_SECURITY_GUIDANCE.coverOnBlur,
    askBeforeOpeningLinks: typeof ask === 'boolean' ? ask : DEFAULT_SECURITY_GUIDANCE.askBeforeOpeningLinks,
    recoveryWordsOffered: typeof offered === 'boolean' ? offered : DEFAULT_SECURITY_GUIDANCE.recoveryWordsOffered,
  };
}

export function writeSecurityGuidance(
  db: SqlDriver,
  patch: Partial<Record<keyof SecurityGuidance, unknown>>,
): SecurityGuidance {
  const given = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as Partial<SecurityGuidance>;
  const next: SecurityGuidance = { ...readSecurityGuidance(db), ...given };
  db.run(
    'INSERT INTO meta (key, value) VALUES (?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEYS.securityGuidance, encoder.encode(JSON.stringify(next))],
  );
  return next;
}

export type LockMode = 'soft' | 'hard';

export type SoftExpiry = 'stay' | 'hard';

export interface AutoLock {
  readonly idleMs: number;
  readonly blurGraceMs: number;
  readonly mode: LockMode;
  readonly softExpiry: SoftExpiry;
  readonly softExpiryMs: number;
  readonly quitWhenLocked: boolean;
  readonly quitAfterMs: number;
}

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

function boundedMs(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback;
}

export function readAutoLock(db: SqlDriver): AutoLock {
  const value = db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.autoLock])[0]?.[0];
  if (!(value instanceof Uint8Array)) return DEFAULT_AUTO_LOCK;

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(value));
  } catch {
    return DEFAULT_AUTO_LOCK;
  }
  if (typeof parsed !== 'object' || parsed === null) return DEFAULT_AUTO_LOCK;
  const row = parsed as Record<string, unknown>;
  const legacyQuit = row['softExpiry'] === 'quit';

  return {
    idleMs: boundedMs(
      row['idleMs'],
      AUTO_LOCK_IDLE_MIN_MS,
      AUTO_LOCK_IDLE_MAX_MS,
      DEFAULT_AUTO_LOCK.idleMs,
    ),
    blurGraceMs: boundedMs(
      row['blurGraceMs'],
      AUTO_LOCK_BLUR_MIN_MS,
      AUTO_LOCK_BLUR_MAX_MS,
      DEFAULT_AUTO_LOCK.blurGraceMs,
    ),
    mode: row['mode'] === 'hard' || row['mode'] === 'soft' ? row['mode'] : DEFAULT_AUTO_LOCK.mode,
    softExpiry:
      row['softExpiry'] === 'stay' || row['softExpiry'] === 'hard'
        ? row['softExpiry']
        : DEFAULT_AUTO_LOCK.softExpiry,
    softExpiryMs: boundedMs(
      row['softExpiryMs'],
      SOFT_EXPIRY_MIN_MS,
      SOFT_EXPIRY_MAX_MS,
      DEFAULT_AUTO_LOCK.softExpiryMs,
    ),
    quitWhenLocked:
      typeof row['quitWhenLocked'] === 'boolean'
        ? row['quitWhenLocked']
        : legacyQuit || DEFAULT_AUTO_LOCK.quitWhenLocked,
    quitAfterMs: boundedMs(
      row['quitAfterMs'] ?? (legacyQuit ? row['softExpiryMs'] : undefined),
      SOFT_EXPIRY_MIN_MS,
      SOFT_EXPIRY_MAX_MS,
      DEFAULT_AUTO_LOCK.quitAfterMs,
    ),
  };
}

export function writeAutoLock(
  db: SqlDriver,
  patch: Partial<Record<keyof AutoLock, unknown>>,
): AutoLock {
  const given = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as Partial<AutoLock>;
  const next: AutoLock = { ...readAutoLock(db), ...given };
  db.run(
    'INSERT INTO meta (key, value) VALUES (?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEYS.autoLock, encoder.encode(JSON.stringify(next))],
  );
  return next;
}

export interface Writing {
  readonly autosave: boolean;
  readonly keepVersions: boolean;
  readonly view: WritingView;
  readonly autoplayMainAudio: boolean;
  readonly spellcheck: boolean;
  readonly spellingLanguage: SpellingLanguage;
}

export type SpellingLanguage = 'en-GB' | 'en-US';

export type WritingView = 'normal' | 'markdown';

export const DEFAULT_WRITING: Writing = Object.freeze({
  autosave: true,
  keepVersions: true,
  view: 'normal',
  autoplayMainAudio: false,
  spellcheck: false,
  spellingLanguage: 'en-GB',
});

export function readWriting(db: SqlDriver): Writing {
  const value = db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.writing])[0]?.[0];
  if (!(value instanceof Uint8Array)) return DEFAULT_WRITING;

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(value));
  } catch {
    return DEFAULT_WRITING;
  }
  if (typeof parsed !== 'object' || parsed === null) return DEFAULT_WRITING;
  const row = parsed as Record<string, unknown>;

  const autosave = row['autosave'];
  const keepVersions = row['keepVersions'];
  const view = row['view'];
  const autoplayMainAudio = row['autoplayMainAudio'] === true;
  const spellcheck = row['spellcheck'];
  const spellingLanguage = row['spellingLanguage'];
  return {
    autoplayMainAudio,
    spellcheck: typeof spellcheck === 'boolean' ? spellcheck : DEFAULT_WRITING.spellcheck,
    spellingLanguage: spellingLanguage === 'en-GB' || spellingLanguage === 'en-US' ? spellingLanguage : DEFAULT_WRITING.spellingLanguage,
    autosave: typeof autosave === 'boolean' ? autosave : DEFAULT_WRITING.autosave,
    keepVersions: typeof keepVersions === 'boolean' ? keepVersions : DEFAULT_WRITING.keepVersions,
    view: view === 'normal' || view === 'markdown' ? view : DEFAULT_WRITING.view,
  };
}

export function writeWriting(
  db: SqlDriver,
  patch: Partial<Record<keyof Writing, unknown>>,
): Writing {
  const given = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as Partial<Writing>;
  const next: Writing = { ...readWriting(db), ...given };
  db.run(
    'INSERT INTO meta (key, value) VALUES (?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEYS.writing, encoder.encode(JSON.stringify(next))],
  );
  return next;
}

export type EntrySort =
  | 'created-desc'
  | 'created-asc'
  | 'edited-desc'
  | 'edited-asc'
  | 'name-asc'
  | 'name-desc';

export const ENTRY_SORTS: readonly EntrySort[] = Object.freeze([
  'created-desc',
  'created-asc',
  'edited-desc',
  'edited-asc',
  'name-asc',
  'name-desc',
]);

export interface View {
  readonly entrySort: EntrySort;
  readonly sidebarWidth: number;
  readonly window: { readonly width: number; readonly height: number } | null;
  readonly entryLayout: EntryLayout;
  readonly colourScheme: ColourScheme;
  readonly theme: Theme;
  readonly tint: Tint;
  readonly accent: Accent;
  readonly typeface: Typeface;
  readonly dateFormat: DateFormat;
  readonly timeFormat: TimeFormat;
}

export type EntryLayout = 'detailed' | 'compact';
export const ENTRY_LAYOUTS: readonly EntryLayout[] = Object.freeze(['detailed', 'compact']);

export type ColourScheme = 'system' | 'light' | 'dark' | 'mixed';
export const COLOUR_SCHEMES: readonly ColourScheme[] = Object.freeze(['system', 'light', 'dark', 'mixed']);

export type Tint = 'none' | 'classic' | 'graphite' | 'tide' | 'fern';
export const TINTS: readonly Tint[] = Object.freeze(['none', 'classic', 'graphite', 'tide', 'fern']);

export type Theme = 'classic' | 'dusk';
export const THEMES: readonly Theme[] = Object.freeze(['classic', 'dusk']);

export type Typeface = 'none' | 'bricolage' | 'gabarito' | 'national-park' | 'petrona';
export const TYPEFACES: readonly Typeface[] = Object.freeze(['none', 'bricolage', 'gabarito', 'national-park', 'petrona']);

export type DateFormat = 'auto' | 'dmy' | 'mdy' | 'ymd' | 'd-mon' | 'mon-d';
export const DATE_FORMATS: readonly DateFormat[] = Object.freeze(['auto', 'dmy', 'mdy', 'ymd', 'd-mon', 'mon-d']);
export type TimeFormat = 'auto' | 'h12' | 'h23';
export const TIME_FORMATS: readonly TimeFormat[] = Object.freeze(['auto', 'h12', 'h23']);

export type Accent =
  | 'none'
  | 'orchid'
  | 'classic-blue'
  | 'tide-blue'
  | 'fern-green'
  | 'gunmetal'
  | 'grapefruit'
  | 'bittersweet'
  | 'sunflower'
  | 'grass'
  | 'mint'
  | 'aqua'
  | 'blue-jeans'
  | 'lavender';
export const ACCENTS: readonly Accent[] = Object.freeze(['none', 'orchid', 'classic-blue', 'tide-blue', 'fern-green', 'gunmetal', 'grapefruit', 'bittersweet', 'sunflower', 'grass', 'mint', 'aqua', 'blue-jeans', 'lavender']);

export const SIDEBAR_MIN_PX = 240;
export const SIDEBAR_MAX_PX = 560;

export const JOURNAL_WINDOW_MIN_PX = 400;
export const JOURNAL_WINDOW_MAX_PX = 16384;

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

export function readView(db: SqlDriver): View {
  const value = db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.view])[0]?.[0];
  if (!(value instanceof Uint8Array)) return DEFAULT_VIEW;

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(value));
  } catch {
    return DEFAULT_VIEW;
  }
  if (typeof parsed !== 'object' || parsed === null) return DEFAULT_VIEW;
  const row = parsed as Record<string, unknown>;

  const sort = row['entrySort'];
  const width = row['sidebarWidth'];
  const layout = row['entryLayout'];
  const scheme = row['colourScheme'];
  const tint = row['tint'];
  const theme = row['theme'];
  const accent = row['accent'];
  const typeface = row['typeface'];
  const dateFormat = row['dateFormat'];
  const timeFormat = row['timeFormat'];
  const size = row['window'];
  const side = (n: unknown): n is number =>
    typeof n === 'number' && Number.isInteger(n) && n >= JOURNAL_WINDOW_MIN_PX && n <= JOURNAL_WINDOW_MAX_PX;
  return {
    window:
      typeof size === 'object' && size !== null && side((size as Record<string, unknown>)['width']) && side((size as Record<string, unknown>)['height'])
        ? { width: (size as { width: number }).width, height: (size as { height: number }).height }
        : DEFAULT_VIEW.window,
    theme: (THEMES as readonly unknown[]).includes(theme) ? (theme as Theme) : DEFAULT_VIEW.theme,
    tint: (TINTS as readonly unknown[]).includes(tint) ? (tint as Tint) : DEFAULT_VIEW.tint,
    accent: (ACCENTS as readonly unknown[]).includes(accent) ? (accent as Accent) : DEFAULT_VIEW.accent,
    typeface: (TYPEFACES as readonly unknown[]).includes(typeface) ? (typeface as Typeface) : DEFAULT_VIEW.typeface,
    dateFormat: (DATE_FORMATS as readonly unknown[]).includes(dateFormat) ? (dateFormat as DateFormat) : DEFAULT_VIEW.dateFormat,
    timeFormat: (TIME_FORMATS as readonly unknown[]).includes(timeFormat) ? (timeFormat as TimeFormat) : DEFAULT_VIEW.timeFormat,
    colourScheme: (COLOUR_SCHEMES as readonly unknown[]).includes(scheme)
      ? (scheme as ColourScheme)
      : DEFAULT_VIEW.colourScheme,
    entryLayout: (ENTRY_LAYOUTS as readonly unknown[]).includes(layout)
      ? (layout as EntryLayout)
      : DEFAULT_VIEW.entryLayout,
    entrySort: (ENTRY_SORTS as readonly unknown[]).includes(sort)
      ? (sort as EntrySort)
      : DEFAULT_VIEW.entrySort,
    sidebarWidth:
      typeof width === 'number' &&
      Number.isInteger(width) &&
      width >= SIDEBAR_MIN_PX &&
      width <= SIDEBAR_MAX_PX
        ? width
        : DEFAULT_VIEW.sidebarWidth,
  };
}

export function writeView(db: SqlDriver, patch: Partial<Record<keyof View, unknown>>): View {
  const given = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as Partial<View>;
  const next: View = { ...readView(db), ...given };
  db.run(
    'INSERT INTO meta (key, value) VALUES (?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEYS.view, encoder.encode(JSON.stringify(next))],
  );
  return next;
}

export const SHORTCUT_ACTIONS: readonly string[] = Object.freeze([
  'lock',
  'quit',
  'search',
  'previousEntry',
  'nextEntry',
  'settings',
  'newEntry',
  'newNotebook',
  'reading',
  'shortcuts',
]);

export function readShortcuts(db: SqlDriver): Readonly<Record<string, string>> {
  const value = db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.shortcuts])[0]?.[0];
  if (!(value instanceof Uint8Array)) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(value));
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
  return Object.fromEntries(
    Object.entries(parsed as Record<string, unknown>).filter(
      (pair): pair is [string, string] =>
        SHORTCUT_ACTIONS.includes(pair[0]) && typeof pair[1] === 'string',
    ),
  );
}

export function writeShortcuts(
  db: SqlDriver,
  patch: Readonly<Record<string, string | null | undefined>>,
): Readonly<Record<string, string>> {
  const next: Record<string, string> = { ...readShortcuts(db) };
  for (const [action, key] of Object.entries(patch)) {
    if (!SHORTCUT_ACTIONS.includes(action) || key === undefined) continue;
    if (key === null) delete next[action];
    else next[action] = key;
  }
  db.run(
    'INSERT INTO meta (key, value) VALUES (?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEYS.shortcuts, encoder.encode(JSON.stringify(next))],
  );
  return next;
}

export interface TrashSettings {
  readonly autoEmpty: boolean;
  readonly days: number;
}

export const TRASH_DAYS_MIN = 1;
export const TRASH_DAYS_MAX = 365;

export const DEFAULT_TRASH_SETTINGS: TrashSettings = Object.freeze({ autoEmpty: true, days: 30 });

export function readTrashSettings(db: SqlDriver): TrashSettings {
  const value = db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.trash])[0]?.[0];
  if (!(value instanceof Uint8Array)) return DEFAULT_TRASH_SETTINGS;

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(value));
  } catch {
    return DEFAULT_TRASH_SETTINGS;
  }
  if (typeof parsed !== 'object' || parsed === null) return DEFAULT_TRASH_SETTINGS;
  const row = parsed as Record<string, unknown>;
  const autoEmpty = row['autoEmpty'];
  const days = row['days'];
  return {
    autoEmpty: typeof autoEmpty === 'boolean' ? autoEmpty : DEFAULT_TRASH_SETTINGS.autoEmpty,
    days:
      typeof days === 'number' && Number.isInteger(days) && days >= TRASH_DAYS_MIN && days <= TRASH_DAYS_MAX
        ? days
        : DEFAULT_TRASH_SETTINGS.days,
  };
}

export interface DocumentExportSettings {
  readonly ask: boolean;
}

export const DEFAULT_DOCUMENT_EXPORT: DocumentExportSettings = Object.freeze({ ask: true });

export function readDocumentExport(db: SqlDriver): DocumentExportSettings {
  const value = db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.documentExport])[0]?.[0];
  if (!(value instanceof Uint8Array)) return DEFAULT_DOCUMENT_EXPORT;
  try {
    const ask = (JSON.parse(decoder.decode(value)) as { ask?: unknown } | null)?.ask;
    return { ask: typeof ask === 'boolean' ? ask : DEFAULT_DOCUMENT_EXPORT.ask };
  } catch {
    return DEFAULT_DOCUMENT_EXPORT;
  }
}

export function writeDocumentExport(db: SqlDriver, patch: Partial<Record<keyof DocumentExportSettings, unknown>>): DocumentExportSettings {
  const next: DocumentExportSettings = {
    ...readDocumentExport(db),
    ...(typeof patch.ask === 'boolean' ? { ask: patch.ask } : {}),
  };
  db.run(
    'INSERT INTO meta (key, value) VALUES (?, ?) ' + 'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEYS.documentExport, encoder.encode(JSON.stringify(next))],
  );
  return next;
}

export function writeTrashSettings(
  db: SqlDriver,
  patch: Partial<Record<keyof TrashSettings, unknown>>,
): TrashSettings {
  const given = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as Partial<TrashSettings>;
  const next: TrashSettings = { ...readTrashSettings(db), ...given };
  db.run(
    'INSERT INTO meta (key, value) VALUES (?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEYS.trash, encoder.encode(JSON.stringify(next))],
  );
  return next;
}

export interface BackupSettings {
  readonly reminderDays: number | null;
  readonly lastAt: number | null;
  readonly recent: readonly RecentBackup[];
}

export interface RecentBackup {
  readonly at: number;
  readonly fingerprint: string | null;
}

const FINGERPRINT = /^[0-9a-f]{64}$/u;

export const BACKUP_HISTORY = 3;

export const BACKUP_REMINDER_DAYS_MIN = 1;
export const BACKUP_REMINDER_DAYS_MAX = 365;

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = Object.freeze({ reminderDays: null, lastAt: null, recent: [] });

const reminderDaysOf = (value: unknown): number | null | undefined =>
  value === null
    ? null
    : typeof value === 'number' && Number.isInteger(value) && value >= BACKUP_REMINDER_DAYS_MIN && value <= BACKUP_REMINDER_DAYS_MAX
      ? value
      : undefined;

const lastAtOf = (value: unknown): number | null | undefined =>
  value === null ? null : typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;

export function readBackupSettings(db: SqlDriver): BackupSettings {
  const value = db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.backup])[0]?.[0];
  if (!(value instanceof Uint8Array)) return DEFAULT_BACKUP_SETTINGS;
  let row: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(decoder.decode(value));
    if (typeof parsed !== 'object' || parsed === null) return DEFAULT_BACKUP_SETTINGS;
    row = parsed as Record<string, unknown>;
  } catch {
    return DEFAULT_BACKUP_SETTINGS;
  }
  const days = reminderDaysOf(row['reminderDays']);
  const last = lastAtOf(row['lastAt']);
  const kept: RecentBackup[] = (Array.isArray(row['recent']) ? row['recent'] : []).flatMap((item: unknown) => {
    const one = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    const at = lastAtOf(one['at']);
    if (typeof at !== 'number') return [];
    const fingerprint = typeof one['fingerprint'] === 'string' && FINGERPRINT.test(one['fingerprint']) ? one['fingerprint'] : null;
    return [{ at, fingerprint }];
  });
  return {
    reminderDays: days === undefined ? DEFAULT_BACKUP_SETTINGS.reminderDays : days,
    lastAt: last === undefined ? DEFAULT_BACKUP_SETTINGS.lastAt : last,
    recent: kept.slice(0, BACKUP_HISTORY),
  };
}

export function writeBackupSettings(
  db: SqlDriver,
  patch: Partial<Record<'reminderDays' | 'lastAt' | 'fingerprint', unknown>>,
): BackupSettings {
  const current = readBackupSettings(db);
  const days = reminderDaysOf(patch.reminderDays);
  const last = lastAtOf(patch.lastAt);
  const next: BackupSettings = {
    reminderDays: days === undefined ? current.reminderDays : days,
    lastAt: last === undefined ? current.lastAt : last,
    recent:
      typeof last === 'number'
        ? [
            { at: last, fingerprint: typeof patch.fingerprint === 'string' && FINGERPRINT.test(patch.fingerprint) ? patch.fingerprint : null },
            ...current.recent,
          ].slice(0, BACKUP_HISTORY)
        : current.recent,
  };
  db.run(
    'INSERT INTO meta (key, value) VALUES (?, ?) ' + 'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [META_KEYS.backup, encoder.encode(JSON.stringify(next))],
  );
  return next;
}

export function oldestEntryAt(db: SqlDriver): number | null {
  const value = db.query('SELECT MIN(created_at) FROM entries WHERE deleted_at IS NULL')[0]?.[0];
  return typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : null;
}
