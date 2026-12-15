import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { fromUtf8, hex, importDocId, markdown } from '@wrenmi/core';

import { itemsFromDatabase, readJoplin } from './import-joplin.js';

import { readSqlite } from './sqlite-read.js';
import { readZip } from './zip-read.js';

const corpus = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures', 'markdown');

interface DayOnePhoto {
  readonly identifier: string;
  readonly md5: string;
  readonly type: string;
}

interface DayOneEntry {
  readonly uuid: string;
  readonly text: string;
  readonly photos?: readonly DayOnePhoto[];
}

function dayOne(zip: string): { journal: string; entry: DayOneEntry; files: Set<string> }[] {
  const members = readZip(readFileSync(join(corpus, 'dayone', zip)));
  const files = new Set(members.map((m) => m.path));
  return members
    .filter((m) => m.path.endsWith('.json'))
    .flatMap((m) =>
      (JSON.parse(fromUtf8(m.bytes)) as { entries: DayOneEntry[] }).entries.map((entry) => ({ journal: m.path, entry, files })),
    );
}

const DAY_ONE = readdirSync(join(corpus, 'dayone')).filter((name) => name.endsWith('.zip')).sort();

describe('Day One exports', () => {
  it('are all here', () => {
    expect(DAY_ONE).toEqual([
      'food-links-to-therapy.zip',
      'selected-entries-with-media.zip',
      'selected-entries-without-media.zip',
      'therapy-links-to-food.zip',
      'whole-journal-with-media.zip',
    ]);
  });

  for (const zip of DAY_ONE) {
    it(`${zip}: every note keeps its words, reads back the same, and settles`, () => {
      const notes = dayOne(zip);
      expect(notes.length).toBeGreaterThan(0);
      for (const { journal, entry } of notes) {
        const where = `${journal} ${entry.uuid}`;
        const first = markdown.parseMarkdown(entry.text);
        const written = markdown.serializeMarkdown(first.doc);
        expect(markdown.skeleton(written), where).toBe(markdown.skeleton(entry.text));
        expect(markdown.parseMarkdown(written).doc, where).toEqual(first.doc);
        expect(markdown.serializeMarkdown(markdown.parseMarkdown(written).doc), where).toBe(written);
      }
    });
  }

  it('keeps as written exactly what the importer has to translate: Day One’s pictures and its <br>', () => {
    const kept: Record<string, number> = {};
    for (const zip of DAY_ONE) {
      for (const { entry } of dayOne(zip)) {
        for (const [reason, count] of Object.entries(markdown.parseMarkdown(entry.text).report.kept)) {
          kept[`${zip} ${reason}`] = (kept[`${zip} ${reason}`] ?? 0) + (count ?? 0);
        }
      }
    }
    expect(kept).toEqual({
      'selected-entries-with-media.zip html': 2,
      'selected-entries-with-media.zip image': 2,
      'selected-entries-without-media.zip html': 2,
      'selected-entries-without-media.zip image': 2,
      'whole-journal-with-media.zip image': 2,
    });
  });

  it('says what each export is: every picture in the text is listed, and its file is there exactly when the media was exported', () => {
    for (const zip of DAY_ONE.filter((name) => name.includes('-media'))) {
      const withMedia = zip.includes('with-media');
      for (const { entry, files } of dayOne(zip)) {
        const shown = [...entry.text.matchAll(/dayone-moment:\/\/([0-9A-F]{32})/g)].map((m) => m[1]);
        expect(shown.length, entry.uuid).toBeGreaterThan(0);
        for (const id of shown) {
          const photo = entry.photos?.find((p) => p.identifier === id);
          expect(photo, `${zip} ${id}`).toBeDefined();
          expect(files.has(`photos/${photo!.md5}.${photo!.type}`), `${zip} ${id}`).toBe(withMedia);
        }
      }
    }
  });
});

function obsidianNotes(): { path: string; text: string }[] {
  const root = join(corpus, 'obsidian', 'vault');
  const out: { path: string; text: string }[] = [];
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = relative === '' ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory() && !entry.name.startsWith('.')) walk(path);
      else if (entry.isFile() && entry.name.endsWith('.md')) out.push({ path, text: readFileSync(join(root, path), 'utf8') });
    }
  };
  walk('');
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

function joplinNotes(profile: string): { title: string; body: string }[] {
  const db = readSqlite(new Uint8Array(readFileSync(join(corpus, 'joplin', profile, 'profile', 'database.sqlite'))));
  return db.table('notes')!.rows.map((row) => ({ title: String(row['title']), body: String(row['body']) }));
}

function holds(text: string, where: string, parse: (text: string) => { doc: markdown.Doc }): void {
  const first = parse(text);
  const written = markdown.serializeMarkdown(first.doc);
  expect(markdown.skeleton(written), where).toBe(markdown.skeleton(text));
  expect(parse(written).doc, where).toEqual(first.doc);
  expect(markdown.serializeMarkdown(parse(written).doc), where).toBe(written);
}

describe('the Obsidian vault', () => {
  it('every note keeps its words, reads back the same, and settles', () => {
    const notes = obsidianNotes();
    expect(notes).toHaveLength(3);
    for (const { path, text } of notes) holds(text, path, (t) => markdown.parseMarkdown(t));
  });
});

describe('Joplin’s profiles', () => {
  for (const profile of ['e2ee-off', 'e2ee-on']) {
    it(`${profile}: every note keeps its words, reads back the same, and settles`, () => {
      const notes = joplinNotes(profile);
      expect(notes).toHaveLength(7);
      for (const { title, body } of notes) holds(body, `${profile} ${title}`, (t) => markdown.parseBody(t));
    });
  }

  it('keeps as written exactly what the importer has to translate, and after it what cannot be converted', () => {
    const raw: Record<string, number> = {};
    for (const { title, body } of joplinNotes('e2ee-on')) {
      for (const [reason, count] of Object.entries(markdown.parseBody(body).report.kept)) raw[`${title} ${reason}`] = (raw[`${title} ${reason}`] ?? 0) + (count ?? 0);
    }
    expect(raw).toEqual({
      '1. Welcome to Joplin! image': 2,
      '4. Tips image': 1,
      '5. Joplin Privacy Policy html': 1,
      'a new note here html': 1,
      'a new note here image': 1,
      'a new note here link': 1,
      'a new note here list': 1,
    });

    const db = readSqlite(new Uint8Array(readFileSync(join(corpus, 'joplin', 'e2ee-on', 'profile', 'database.sqlite'))));
    const journal = readJoplin(itemsFromDatabase(db), (source) => importDocId(new Uint8Array(16), source));
    const after: Record<string, number> = {};
    for (const entry of journal.entries) {
      for (const [reason, count] of Object.entries(journal.reports.get(hex(entry.docId))?.kept ?? {})) {
        after[`${entry.title} ${reason}`] = (after[`${entry.title} ${reason}`] ?? 0) + (count ?? 0);
      }
    }
    expect(after).toEqual({
      '5. Joplin Privacy Policy html': 1,
      'a new note here list': 1,
    });
  });
});
