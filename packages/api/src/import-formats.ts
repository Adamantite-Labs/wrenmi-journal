import type { ImportSourceApp } from '@wrenmi/api-contract';

export type ImportFormatId =
  | 'dayone-json'
  | 'joplin-profile'
  | 'joplin-sync'
  | 'joplin-cipher'
  | 'joplin-items'
  | 'obsidian-vault';

export interface ImportFormat {
  readonly app: Exclude<ImportSourceApp, 'wrenmi' | 'markdown'>;
  readonly name: string;
  readonly marker: string | null;
  readonly known: readonly (string | number)[];
  readonly unknown: 'refuse' | 'say';
  readonly checkedWith: string;
  readonly fixtures: readonly string[];
}

export const IMPORT_FORMATS: Readonly<Record<ImportFormatId, ImportFormat>> = {
  'dayone-json': {
    app: 'dayone',
    name: 'Day One’s JSON export',
    marker: 'metadata.version, in each journal’s JSON file',
    known: ['1.0'],
    unknown: 'say',
    checkedWith: 'Day One’s web app, 2026-10-23',
    fixtures: [
      'fixtures/markdown/dayone/whole-journal-with-media.zip',
      'fixtures/markdown/dayone/selected-entries-with-media.zip',
      'fixtures/markdown/dayone/selected-entries-without-media.zip',
      'fixtures/markdown/dayone/food-links-to-therapy.zip',
      'fixtures/markdown/dayone/therapy-links-to-food.zip',
    ],
  },
  'joplin-profile': {
    app: 'joplin',
    name: 'Joplin’s database',
    marker: 'the version table of database.sqlite',
    known: [54],
    unknown: 'refuse',
    checkedWith: 'Joplin 3.7 on macOS, 2026-10-26',
    fixtures: ['fixtures/markdown/joplin/e2ee-off/profile/database.sqlite', 'fixtures/markdown/joplin/e2ee-on/profile/database.sqlite'],
  },
  'joplin-sync': {
    app: 'joplin',
    name: 'Joplin’s sync folder',
    marker: 'version, in the sync folder’s info.json',
    known: [3],
    unknown: 'refuse',
    checkedWith: 'Joplin 3.7 on macOS, 2026-10-26',
    fixtures: ['fixtures/markdown/joplin/e2ee-on/sync/info.json'],
  },
  'joplin-cipher': {
    app: 'joplin',
    name: 'Joplin’s encryption',
    marker: 'encryption_method of each master key in info.json',
    known: [8],
    unknown: 'refuse',
    checkedWith: 'Joplin 3.7 on macOS, 2026-10-26',
    fixtures: ['fixtures/markdown/joplin/e2ee-on/sync/info.json'],
  },
  'joplin-items': {
    app: 'joplin',
    name: 'Joplin’s items, in a JEX file or a RAW export',
    marker: null,
    known: [],
    unknown: 'say',
    checkedWith: 'Joplin 3.7 on macOS, 2026-10-26',
    fixtures: ['fixtures/markdown/joplin/e2ee-off/export.jex', 'fixtures/markdown/joplin/e2ee-on/export.jex'],
  },
  'obsidian-vault': {
    app: 'obsidian',
    name: 'An Obsidian vault',
    marker: null,
    known: [],
    unknown: 'say',
    checkedWith: 'Obsidian, 2026-10-25',
    fixtures: ['fixtures/markdown/obsidian/vault', 'fixtures/markdown/obsidian/vault.zip'],
  },
};

export function isKnownVersion(format: ImportFormatId, version: string | number): boolean {
  return IMPORT_FORMATS[format].known.includes(version);
}

export function knownVersions(format: ImportFormatId): string {
  return IMPORT_FORMATS[format].known.map(String).join(', ');
}
