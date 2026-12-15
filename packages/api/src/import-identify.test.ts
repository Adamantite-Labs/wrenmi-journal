import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ARCHIVE_MAGIC, utf8 } from '@wrenmi/core';

import { identifyImportSource } from './import-source.js';
import { writeZip } from './zip.js';

const here = dirname(fileURLToPath(import.meta.url));
let workspace = '';

beforeAll(() => {
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'import-identify-'));
});

afterAll(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

const JOURNAL = utf8('{"format":"wrenmi-export","entries":[]}');

function fileAt(name: string, bytes: Uint8Array): string {
  const path = join(workspace, name);
  writeFileSync(path, bytes);
  return path;
}

describe('identifying a chosen import', () => {
  it('names an archive from its magic, and asks for a password, without decrypting it', async () => {
    const bytes = new Uint8Array(64);
    bytes.set(ARCHIVE_MAGIC, 0);
    expect(await identifyImportSource(fileAt('archive', bytes))).toMatchObject({
      kind: 'archive',
      needsPassword: true,
    });
  });

  it('names a JSON export zip, and needs no password for it', async () => {
    const zip = writeZip([{ path: 'journal.json', bytes: JOURNAL }]);
    expect(await identifyImportSource(fileAt('export.zip', zip))).toMatchObject({
      kind: 'json',
      needsPassword: false,
    });
  });

  it('names a Markdown export rather than refusing it here', async () => {
    const zip = writeZip([{ path: 'entries/monday.md', bytes: utf8('# Monday') }]);
    expect(await identifyImportSource(fileAt('markdown.zip', zip))).toMatchObject({
      kind: 'markdown',
      needsPassword: false,
    });
  });

  it('recognises a locked zip as locked rather than as unreadable', async () => {
    const locked = writeZip([{ path: 'journal.json', bytes: JOURNAL }], {
      passphrase: 'ritual sponsor mango velvet tribe olive',
      randomBytes: (n: number) => new Uint8Array(n).fill(4),
    });
    expect(await identifyImportSource(fileAt('locked.zip', locked))).toMatchObject({
      kind: 'locked-zip',
      needsPassword: true,
    });
  });

  it('reads a folder by what is in it', async () => {
    const folder = join(workspace, 'as-json');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'journal.json'), JOURNAL);
    expect(await identifyImportSource(folder)).toMatchObject({ kind: 'json', needsPassword: false });

    const flat = join(workspace, 'as-markdown');
    mkdirSync(flat, { recursive: true });
    writeFileSync(join(flat, 'monday.md'), utf8('# Monday'));
    expect(await identifyImportSource(flat)).toMatchObject({ kind: 'markdown', needsPassword: false });
  });

  it('says it does not recognise anything else, and asks for nothing', async () => {
    expect(await identifyImportSource(fileAt('rubbish', utf8('not an export')))).toMatchObject({
      kind: 'unknown',
      needsPassword: false,
    });
    expect(await identifyImportSource(join(workspace, 'nothing-here'))).toMatchObject({
      kind: 'unknown',
      needsPassword: false,
    });
  });
});

describe('Markdown by its own name', () => {
  it('takes a plain folder, an Obsidian vault and a .md file under Markdown, and tells no one they chose wrong', async () => {
    const plain = join(workspace, 'md-plain');
    mkdirSync(join(plain, 'Trips'), { recursive: true });
    writeFileSync(join(plain, 'Trips', 'Lisbon.md'), utf8('# Lisbon'));
    const vault = join(workspace, 'md-vault');
    mkdirSync(join(vault, '.obsidian'), { recursive: true });
    writeFileSync(join(vault, 'note.md'), utf8('a note'));
    const note = fileAt('Groceries.md', utf8('- milk'));

    expect(await identifyImportSource(plain, 'markdown')).toEqual({ kind: 'markdown', needsPassword: false, app: 'markdown', accepted: true });
    expect(await identifyImportSource(vault, 'markdown')).toEqual({ kind: 'obsidian', needsPassword: false, app: 'markdown', accepted: true });
    expect(await identifyImportSource(note, 'markdown')).toEqual({ kind: 'markdown', needsPassword: false, app: 'markdown', accepted: true });
    expect(await identifyImportSource(plain, 'obsidian')).toMatchObject({ app: 'obsidian', accepted: true });
    expect(await identifyImportSource(note, 'obsidian')).toMatchObject({ kind: 'markdown', accepted: false });
  });

  it('names Markdown chosen as another source as Markdown, so the screen can send the person there', async () => {
    const zip = fileAt('notes.zip', writeZip([{ path: 'entries/monday.md', bytes: utf8('# Monday') }]));
    expect(await identifyImportSource(zip, 'wrenmi')).toMatchObject({ kind: 'markdown', app: 'markdown' });
    expect(await identifyImportSource(zip, 'dayone')).toMatchObject({ kind: 'markdown', app: 'markdown' });
  });
});
