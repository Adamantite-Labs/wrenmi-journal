import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { IMPORT_SOURCES, SHARED_BOUNDS, type ImportSourceApp } from '@wrenmi/api-contract';
import { ARCHIVE_MAGIC, importDocId, markdown, utf8, type Argon2idFn } from '@wrenmi/core';

import { readDayOne } from './import-dayone.js';
import { ImportOutOfBoundsError, WrongImportSourceError, checkJournal } from './import-rules.js';
import { identifyImportSource, openImportSource } from './import-source.js';
import { writeZip } from './zip.js';
import { readZip } from './zip-read.js';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = join(here, '..', 'build', 'test-scratch');
mkdirSync(scratch, { recursive: true });
const workspace = mkdtempSync(join(scratch, 'import-rules-'));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

const dayone = join(here, '..', '..', '..', 'fixtures', 'markdown', 'dayone');
const VAULT = new Uint8Array(16).fill(5);
const idFor = (source: string): Uint8Array => importDocId(VAULT, source);
const argon2id: Argon2idFn = () => Promise.reject(new Error('no archive in these cases'));

const open = (path: string, app: ImportSourceApp) =>
  openImportSource(path, { app, password: new Uint8Array(0), argon2id, idFor });

function wrenmiExport(createdAt = '2026-01-01T00:00:00.000Z'): Uint8Array {
  const journal = {
    format: 'wrenmi-export',
    version: 1,
    entries: [
      {
        docId: 'ab'.repeat(16),
        title: 'One',
        bodyState: Buffer.from([0, 0]).toString('base64'),
        tags: [],
        createdAt,
        updatedAt: createdAt,
        trashedAt: null,
        attachments: [],
        notebookId: null,
      },
    ],
  };
  return writeZip([{ path: 'journal.json', bytes: utf8(JSON.stringify(journal)) }]);
}

function fileAt(name: string, bytes: Uint8Array): string {
  const path = join(workspace, name);
  writeFileSync(path, bytes);
  return path;
}

describe('every source has a row, and an unbuilt one accepts nothing', () => {
  it('lists the sources the settings page offers, the built ones taking files', () => {
    expect(Object.keys(IMPORT_SOURCES).sort()).toEqual(['dayone', 'joplin', 'markdown', 'obsidian', 'wrenmi']);
    for (const [app, rules] of Object.entries(IMPORT_SOURCES)) {
      const takes = Object.values(rules.accepts).some(Boolean);
      expect(takes, app).toBe(rules.available);
    }
  });

  it('refuses a source that is not built, whatever the file', async () => {
    await expect(open(fileAt('for-markdown.zip', wrenmiExport()), 'markdown')).rejects.toBeInstanceOf(
      WrongImportSourceError,
    );
  });

  it('refuses a Wrenmi Journal export chosen as Joplin, and names it', async () => {
    const error = await open(fileAt('for-joplin.zip', wrenmiExport()), 'joplin').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WrongImportSourceError);
    expect((error as WrongImportSourceError).found).toBe('wrenmi');
  });
});

describe('a file is held to the source the user chose', () => {
  it('refuses a Day One export chosen as Wrenmi Journal, and names it', async () => {
    const error = await open(join(dayone, 'selected-entries-without-media.zip'), 'wrenmi').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WrongImportSourceError);
    expect((error as WrongImportSourceError).found).toBe('dayone');
  });

  it('refuses a Wrenmi Journal export chosen as Day One', async () => {
    const error = await open(fileAt('wrenmi.zip', wrenmiExport()), 'dayone').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WrongImportSourceError);
    expect((error as WrongImportSourceError).found).toBe('wrenmi');
  });

  it('refuses a transfer file chosen as Day One before asking anything of it', async () => {
    const bytes = new Uint8Array(64);
    bytes.set(ARCHIVE_MAGIC, 0);
    await expect(open(fileAt('transfer.wrenmi', bytes), 'dayone')).rejects.toBeInstanceOf(WrongImportSourceError);
  });

  it('reads each when it is chosen as what it is', async () => {
    expect((await open(fileAt('mine.zip', wrenmiExport()), 'wrenmi')).journal.entries).toHaveLength(1);
    expect((await open(join(dayone, 'selected-entries-without-media.zip'), 'dayone')).app).toBe('dayone');
  });

  it('says on identify whose export it is, and whether the chosen source takes it', async () => {
    const zip = join(dayone, 'selected-entries-without-media.zip');
    expect(await identifyImportSource(zip, 'wrenmi')).toEqual({
      kind: 'dayone',
      needsPassword: false,
      app: 'dayone',
      accepted: true,
    });
    const bytes = new Uint8Array(64);
    bytes.set(ARCHIVE_MAGIC, 0);
    expect(await identifyImportSource(fileAt('transfer2.wrenmi', bytes), 'dayone')).toMatchObject({
      kind: 'archive',
      app: 'wrenmi',
      accepted: false,
    });
  });
});

describe('hostile files are bounded', () => {
  it('stops a ZIP bomb at the cap, before inflating past it', () => {
    const bomb = writeZip([{ path: 'journal.json', bytes: new Uint8Array(4 * 1024 * 1024) }]);
    expect(bomb.length).toBeLessThan(64 * 1024);
    expect(() => readZip(bomb, undefined, { maxFiles: 10, maxUnpackedBytes: 1024 * 1024 })).toThrow(
      ImportOutOfBoundsError,
    );
    expect(readZip(bomb, undefined, { maxFiles: 10, maxUnpackedBytes: 8 * 1024 * 1024 })[0]!.bytes.length).toBe(
      4 * 1024 * 1024,
    );
  });

  it('counts every member against the cap together, not each on its own', () => {
    const files = Array.from({ length: 4 }, (_, i) => ({ path: `p${String(i)}`, bytes: new Uint8Array(400_000) }));
    expect(() => readZip(writeZip(files), undefined, { maxFiles: 10, maxUnpackedBytes: 1_000_000 })).toThrow(
      ImportOutOfBoundsError,
    );
  });

  it('refuses a zip listing more files than its bound before reading any', () => {
    const files = Array.from({ length: 12 }, (_, i) => ({ path: `f${String(i)}`, bytes: utf8('x') }));
    expect(() => readZip(writeZip(files), undefined, { maxFiles: 10, maxUnpackedBytes: 1e9 })).toThrow(
      /holds 12 files/,
    );
  });

  it('refuses a file larger than any export without reading it', async () => {
    const path = fileAt('enormous.zip', new Uint8Array(0));
    truncateSync(path, SHARED_BOUNDS.maxFileBytes + 1);
    await expect(open(path, 'wrenmi')).rejects.toBeInstanceOf(ImportOutOfBoundsError);
    expect((await identifyImportSource(path, 'wrenmi')).kind).toBe('too-large');
  });

  it('refuses a date no journal can have, from any source', async () => {
    await expect(open(fileAt('far.zip', wrenmiExport('+275760-09-13T00:00:00.000Z')), 'wrenmi')).rejects.toThrow(
      /275760/,
    );
    const day = {
      metadata: { version: '1.0' },
      entries: [{ uuid: 'C'.repeat(32), creationDate: '1700-01-01T00:00:00Z', text: 'Old' }],
    };
    const journal = readDayOne([{ path: 'Old.json', bytes: utf8(JSON.stringify(day)) }], idFor);
    expect(() => checkJournal(journal, IMPORT_SOURCES.dayone)).toThrow(/1700/);
  });

  it('refuses more entries than an import takes', () => {
    const journal = readDayOne(
      [
        {
          path: 'Many.json',
          bytes: utf8(
            JSON.stringify({
              metadata: { version: '1.0' },
              entries: ['A', 'B', 'D'].map((c) => ({ uuid: c.repeat(32), creationDate: '2026-01-01T00:00:00Z', text: c })),
            }),
          ),
        },
      ],
      idFor,
    );
    expect(() => checkJournal(journal, { ...IMPORT_SOURCES.dayone, maxEntries: 2 })).toThrow(/3 entries/);
  });

  it('does not follow a link out of a chosen folder', async (ctx) => {
    const outside = fileAt('secret.txt', utf8('not a photograph'));
    const folder = join(workspace, 'linked-export');
    mkdirSync(join(folder, 'attachments'), { recursive: true });
    writeFileSync(join(folder, 'journal.json'), readZip(wrenmiExport())[0]!.bytes);
    try {
      symlinkSync(outside, join(folder, 'attachments', 'photo.jpg'));
    } catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return ctx.skip();
      throw error;
    }
    const source = await open(folder, 'wrenmi');
    expect(await source.has('attachments/photo.jpg')).toBe(false);
    expect(await source.read('attachments/photo.jpg')).toBeUndefined();
  });

  it('does not follow a linked folder out of a chosen folder either', async () => {
    const elsewhere = join(workspace, 'elsewhere');
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, 'photo.jpg'), utf8('not a photograph'));
    const folder = join(workspace, 'linked-folder-export');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'journal.json'), readZip(wrenmiExport())[0]!.bytes);
    symlinkSync(elsewhere, join(folder, 'attachments'), process.platform === 'win32' ? 'junction' : 'dir');
    const source = await open(folder, 'wrenmi');
    expect(await source.has('attachments/photo.jpg')).toBe(false);
    expect(await source.read('attachments/photo.jpg')).toBeUndefined();
  });
});

describe('local, in memory, and nothing fetched', () => {
  const importers = readdirSync(here)
    .filter((name) => /^(import|zip|archive|tar|sqlite)[\w-]*\.ts$/.test(name) && !name.endsWith('.test.ts'))
    .map(
      (name) =>
        [
          name,
          readFileSync(join(here, name), 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/^\s*\/\/.*$/gm, ''),
        ] as const,
    );

  it('reads every importer, the readers a JEX file and a Joplin profile go through among them', () => {
    expect(importers.map(([name]) => name)).toEqual(expect.arrayContaining(['import-joplin.ts', 'tar-read.ts', 'sqlite-read.ts']));
  });

  it('reaches no network: no socket module and no fetch in any importer', () => {
    expect(importers.length).toBeGreaterThan(5);
    for (const [name, text] of importers) {
      expect(text, name).not.toMatch(/node:(net|http|https|tls|dgram)'|\bfetch\(|XMLHttpRequest|WebSocket/);
    }
  });

  it('writes nothing to the disk: no temporary folder and no file written by an importer', () => {
    for (const [name, text] of importers) {
      expect(text, name).not.toMatch(/tmpdir|mkdtemp|writeFile|createWriteStream|\bcopyFile|\brename\(/);
    }
  });

  it('keeps a picture at a web address by its address, never fetched or attached', () => {
    const day = {
      metadata: { version: '1.0' },
      entries: [{ uuid: 'E'.repeat(32), creationDate: '2026-01-01T00:00:00Z', text: 'Look\n\n![](https://example.com/a.jpg)' }],
    };
    const journal = readDayOne([{ path: 'Web.json', bytes: utf8(JSON.stringify(day)) }], idFor);
    expect(journal.attachments).toEqual([]);
    expect(markdown.stateToMarkdown(journal.entries[0]!.bodyState).markdown).toContain('https://example.com/a.jpg');
  });
});
