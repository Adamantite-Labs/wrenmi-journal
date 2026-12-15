import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { importDocId } from '@wrenmi/core';

import { dayOneVersions } from './import-dayone.js';
import { IMPORT_FORMATS, isKnownVersion, type ImportFormatId } from './import-formats.js';
import { readSyncInfo } from './import-joplin.js';
import { memberSource } from './import-source.js';
import { readSqlite } from './sqlite-read.js';
import { readZipTree } from './zip-read.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const bytesOf = (path: string): Uint8Array => new Uint8Array(readFileSync(join(root, path)));
const idFor = (source: string): Uint8Array => importDocId(new Uint8Array(16).fill(6), source);

const READ: Partial<Record<ImportFormatId, (path: string) => readonly (string | number)[]>> = {
  'dayone-json': (path) => dayOneVersions(readZipTree(bytesOf(path)).files),
  'joplin-profile': (path) => [readSqlite(bytesOf(path)).table('version')?.rows[0]?.['version'] as number],
  'joplin-sync': (path) => [(JSON.parse(readFileSync(join(root, path), 'utf8')) as { version: number }).version],
  'joplin-cipher': (path) => readSyncInfo(bytesOf(path))?.keys.map((k) => k.encryption_method) ?? [],
};

describe('the formats this build reads', () => {
  for (const [id, format] of Object.entries(IMPORT_FORMATS) as [ImportFormatId, (typeof IMPORT_FORMATS)[ImportFormatId]][]) {
    it(`${id}: every fixture is there, and says a version the row lists`, () => {
      expect(format.fixtures.length).toBeGreaterThan(0);
      for (const path of format.fixtures) expect(existsSync(join(root, path)), path).toBe(true);
      expect(format.marker === null).toBe(format.known.length === 0);
      const read = READ[id];
      expect(read === undefined).toBe(format.marker === null);
      for (const path of format.fixtures) {
        const versions = read?.(path) ?? [];
        expect(versions.length > 0, path).toBe(format.marker !== null);
        for (const version of versions) expect(isKnownVersion(id, version), `${path}: ${String(version)}`).toBe(true);
      }
    });
  }
});

describe('a Day One export of a version not checked against', () => {
  const asVersion = (version: string) =>
    readZipTree(bytesOf(IMPORT_FORMATS['dayone-json'].fixtures[0]!)).files.map((file) => {
      if (!file.path.endsWith('.json') || file.path.includes('/')) return file;
      const journal = JSON.parse(new TextDecoder().decode(file.bytes)) as { metadata: { version: string } };
      journal.metadata.version = version;
      return { ...file, bytes: new TextEncoder().encode(JSON.stringify(journal)) };
    });

  it('is read, and carries the version for the review to say', () => {
    const source = memberSource(asVersion('2.0'), idFor);
    expect(source.journal.entries.length).toBeGreaterThan(0);
    expect(source.unchecked).toEqual({ format: 'Day One’s JSON export', version: '2.0' });
  });

  it('says nothing for a version it knows', () => {
    expect(memberSource(asVersion('1.0'), idFor).unchecked).toBeUndefined();
  });
});
