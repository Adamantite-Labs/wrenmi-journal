import { z } from 'zod';

export const ImportSourceApp = z.enum(['wrenmi', 'dayone', 'joplin', 'obsidian', 'markdown']);
export type ImportSourceApp = z.infer<typeof ImportSourceApp>;

export interface ImportShapes {
  readonly folder: boolean;
  readonly zip: boolean;
  readonly archive: boolean;
  readonly tar: boolean;
  readonly note: boolean;
}

export interface ImportSourceRules {
  readonly available: boolean;
  readonly accepts: ImportShapes;
  readonly maxFileBytes: number;
  readonly maxFiles: number;
  readonly maxUnpackedBytes: number;
  readonly maxEntries: number;
  readonly earliest: number;
  readonly latest: number;
}

export const SHARED_BOUNDS = {
  maxFileBytes: 2 ** 31 - 1,
  maxFiles: 100_000,
  maxUnpackedBytes: 2 ** 31 - 1,
  maxEntries: 1_000_000,
  earliest: Date.UTC(1800, 0, 1),
  latest: Date.UTC(2200, 0, 1),
} as const;

export const IMPORT_SOURCES: Readonly<Record<ImportSourceApp, ImportSourceRules>> = {
  wrenmi: { available: true, accepts: { folder: true, zip: true, archive: true, tar: false, note: false }, ...SHARED_BOUNDS },
  dayone: { available: true, accepts: { folder: true, zip: true, archive: false, tar: false, note: false }, ...SHARED_BOUNDS },
  joplin: { available: true, accepts: { folder: true, zip: true, archive: false, tar: true, note: false }, ...SHARED_BOUNDS },
  obsidian: { available: true, accepts: { folder: true, zip: true, archive: false, tar: false, note: false }, ...SHARED_BOUNDS },
  markdown: { available: true, accepts: { folder: true, zip: true, archive: false, tar: false, note: true }, ...SHARED_BOUNDS },
};

export const IMPORT_SOURCE_ORDER: readonly ImportSourceApp[] = ['wrenmi', 'dayone', 'markdown', 'obsidian', 'joplin'];
