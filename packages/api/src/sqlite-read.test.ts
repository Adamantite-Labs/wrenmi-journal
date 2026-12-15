import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { NotASqliteError, columnsOf, readSqlite } from './sqlite-read.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, '..', '..', '..', 'fixtures');
const overflow = (): Uint8Array => new Uint8Array(readFileSync(join(fixtures, 'sqlite', 'overflow.sqlite')));
const joplin = (): Uint8Array => new Uint8Array(readFileSync(join(fixtures, 'markdown', 'joplin', 'e2ee-off', 'profile', 'database.sqlite')));

const bodyOf = (i: number): string =>
  Array.from({ length: i * 61 }, (_, j) => String.fromCharCode(0x61 + ((j * 7 + i) % 26))).join('') + ' ✓';

describe('reading tables', () => {
  it('reads every row of a table spread over interior and overflow pages', () => {
    const rows = readSqlite(overflow()).table('rows')!.rows;
    expect(rows).toHaveLength(61);
    rows.slice(0, 60).forEach((row, index) => {
      const i = index + 1;
      expect(row).toEqual({ id: i, body: bodyOf(i), n: i / 4, b: new Uint8Array(i).fill(i % 256), added: 'later' });
    });
    expect(rows[60]).toEqual({ id: 61, body: 'last', n: -1.5, b: null, added: 'given' });
  });

  it('lists the tables, and answers null for one that is not there', () => {
    const db = readSqlite(joplin());
    expect(db.tables).toEqual(expect.arrayContaining(['notes', 'folders', 'tags', 'note_tags', 'resources', 'version']));
    expect(db.table('nothing')).toBeNull();
    expect(db.table('notes')!.rows).toHaveLength(7);
  });

  it('reads the column list of a CREATE TABLE, quotes, constraints and defaults included', () => {
    expect(columnsOf(`CREATE TABLE "a b" ("x y" TEXT DEFAULT 'it''s', [z] INT DEFAULT -3, id INTEGER PRIMARY KEY, CHECK (z > 0), UNIQUE (z))`)).toEqual([
      { name: 'x y', rowid: false, fallback: "it's" },
      { name: 'z', rowid: false, fallback: -3 },
      { name: 'id', rowid: true, fallback: null },
    ]);
  });
});

describe('damaged and hostile files are refused', () => {
  it('refuses a file that is not SQLite', () => {
    expect(() => readSqlite(new TextEncoder().encode('not a database at all, not even close to one'.repeat(4)))).toThrow(NotASqliteError);
  });

  it('refuses a database cut short: it names pages that are not in the file', () => {
    const bytes = overflow();
    expect(() => readSqlite(bytes.subarray(0, 512 * 3)).table('rows')).toThrow(/not in the file/);
  });

  it('refuses a database stored as UTF-16', () => {
    const bytes = overflow().slice();
    bytes[59] = 2;
    expect(() => readSqlite(bytes)).toThrow(/UTF-16/);
  });

  it('refuses a table that loops back on itself rather than reading forever', () => {
    const bytes = overflow().slice();
    const view = new DataView(bytes.buffer);
    const root = ROWS_ROOT;
    const at = (root - 1) * 512;
    expect(bytes[at]).toBe(0x05);
    view.setUint32(at + 8, root);
    expect(() => readSqlite(bytes).table('rows')).toThrow(/visits a page twice/);
  });

  it('refuses a broken overflow chain', () => {
    const bytes = overflow().slice();
    const pages = bytes.length / 512;
    const keep = new Set(btreePages(bytes));
    expect(keep.size).toBeGreaterThan(1);
    for (let p = 2; p <= pages; p++) if (!keep.has(p)) bytes.fill(0, (p - 1) * 512, p * 512);
    expect(() => readSqlite(bytes).table('rows')).toThrow(/overflow chain is broken/);
  });
});

const ROWS_ROOT = 2;

function btreePages(bytes: Uint8Array): number[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const out: number[] = [];
  const visit = (page: number): void => {
    out.push(page);
    const at = (page - 1) * 512;
    if (bytes[at] !== 0x05) return;
    const cells = view.getUint16(at + 3);
    for (let i = 0; i < cells; i++) visit(view.getUint32(at + view.getUint16(at + 12 + i * 2)));
    visit(view.getUint32(at + 8));
  };
  visit(ROWS_ROOT);
  return out;
}
