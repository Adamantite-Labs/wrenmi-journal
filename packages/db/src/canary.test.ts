import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HybridLogicalClock, documentWithText, encodeState, utf8, withFieldValues } from '@wrenmi/core';
import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';

import { EntryRepository } from './entries.js';
import { FieldRepository } from './fields.js';
import { ensureVaultId } from './vault-meta.js';
import { migrate } from './migrations.js';
import { isPlaintextIndexTable } from './schema.js';
import type { SqlDriver } from './driver.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const CANARIES = {
  title: 'CANARY-TITLE-a7f3d91c',
  body: 'CANARY-BODY-4e8b02fa',
  tag: 'canary-tag-91d7cc2b',
  secondTitle: 'CANARY-TITLE2-55ba17de',
  fieldName: 'CANARY-FIELD-3b9e61f0',
  fieldOption: 'CANARY-OPTION-d27c84aa',
  fieldValue: 'CANARY-VALUE-6f15e0b3',
} as const;

const body = (text: string): Uint8Array => encodeState(documentWithText(text));

const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
const MASTER_KEY = new Uint8Array(32).fill(0x3c);

let workspace = '';
let containerPath = '';
let release: (() => void) | undefined;
let geometry: ContainerGeometry;
let header: SlotHeader;
let sizes: SlotSizes = { dbSize: 0, walSize: 0, journalSize: 0 };
const SLOT = 2;

async function withRawSlot<T>(body: (db: SqlDriver) => T): Promise<T> {
  const { withMountedSlot } = await import('@wrenmi/container');
  const { result, sizes: after } = await withMountedSlot(
    { path: containerPath, slot: geometry.slots[SLOT]!, header, sizes },
    (slot) => body(slot as unknown as SqlDriver),
  );
  sizes = after;
  return result as T;
}

function dumpEveryCell(db: SqlDriver, opts: { readonly index?: boolean } = {}): unknown[] {
  const wantIndex = opts.index === true;
  const tables = db
    .query("SELECT name FROM sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'")
    .map((row) => String(row[0]))
    .filter((name) => isPlaintextIndexTable(name) === wantIndex);
  const cells: unknown[] = [];
  for (const table of tables) {
    for (const row of db.query(`SELECT * FROM "${table.replace(/"/g, '""')}"`)) cells.push(...row);
  }
  return cells;
}

function cellsContain(cells: readonly unknown[], needle: string): boolean {
  const target = Buffer.from(needle, 'utf8');
  for (const cell of cells) {
    if (cell === null || cell === undefined) continue;
    const bytes =
      cell instanceof Uint8Array ? Buffer.from(cell) : Buffer.from(String(cell), 'utf8');
    if (bytes.includes(target)) return true;
  }
  return false;
}

function fileContains(needle: string): boolean {
  const bytes = readFileSync(containerPath);
  return bytes.includes(Buffer.from(needle, 'utf8')) || bytes.includes(Buffer.from(needle, 'utf16le'));
}

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, acquireContainerLock, newSlotHeader } = await import(
    '@wrenmi/container'
  );
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'canary-'));
  containerPath = join(workspace, 'container');

  const created = createContainer(randomBytes, { regionBytes: 512 * 1024 });
  writeFileSync(containerPath, created.bytes);
  geometry = created.geometry;
  header = newSlotHeader(randomBytes, MASTER_KEY, Date.now());

  const lock = acquireContainerLock(containerPath);
  release = () => lock?.release();

  await withRawSlot((db) => {
    migrate(db);
    const repo = new EntryRepository({
      db,
      masterKey: MASTER_KEY,
      vaultId: ensureVaultId(db, randomBytes),
      clock: new HybridLogicalClock(new Uint8Array(16).fill(9), () => Date.now()),
      randomBytes,
      nowMs: () => Date.now(),
    });
    repo.create({
      title: CANARIES.title,
      bodyState: body(CANARIES.body),
      tags: [CANARIES.tag],
    });
    const second = repo.create({ title: CANARIES.secondTitle, bodyState: body('x'), tags: [] });
    repo.update(second, { title: CANARIES.secondTitle, bodyState: body(CANARIES.body) });
    repo.softDelete(second);

    const fields = new FieldRepository({
      db,
      masterKey: MASTER_KEY,
      vaultId: ensureVaultId(db, randomBytes),
      clock: new HybridLogicalClock(new Uint8Array(16).fill(9), () => Date.now()),
      randomBytes,
      nowMs: () => Date.now(),
      entries: repo,
    });
    const choice = fields.create({ name: CANARIES.fieldName, type: 'choice', options: [CANARIES.fieldOption], scope: { kind: 'all' } });
    const text = fields.create({ name: 'Note', type: 'text', options: [], scope: { kind: 'all' } });
    const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
    const third = repo.create({ title: 'Fields', bodyState: body('y'), tags: [] });
    repo.update(third, {
      bodyState: withFieldValues(repo.get(third)!.bodyState, { [hex(choice)]: CANARIES.fieldOption, [hex(text)]: CANARIES.fieldValue })!,
    });
  });
}, 120_000);

afterAll(() => {
  release?.();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('no plaintext survives anywhere', () => {
  it('does not appear in the container file, at any offset', () => {
    for (const [field, canary] of Object.entries(CANARIES)) {
      expect(fileContains(canary), `plaintext "${field}" found in the container file`).toBe(false);
    }
  });

  it('does not appear in any cell of any table, read outside the repository', () => {
    return withRawSlot((db) => {
      const cells = dumpEveryCell(db);
      expect(cells.length).toBeGreaterThan(0);
      for (const [field, canary] of Object.entries(CANARIES)) {
        expect(cellsContain(cells, canary), `plaintext "${field}" found in a cell`).toBe(false);
      }
    });
  });

  it('DOES appear in the search index, which is the exemption working as designed', () => {
    return withRawSlot((db) => {
      const indexCells = dumpEveryCell(db, { index: true });
      expect(indexCells.length).toBeGreaterThan(0);
      expect(cellsContain(indexCells, CANARIES.body)).toBe(true);
      expect(cellsContain(indexCells, CANARIES.fieldValue)).toBe(true);
    });
  });

  it('does not appear in sqlite_schema', () => {
    return withRawSlot((db) => {
      const schema = db
        .query('SELECT sql FROM sqlite_schema')
        .map((row) => (row[0] === null ? '' : String(row[0])))
        .join('\n');
      for (const [field, canary] of Object.entries(CANARIES)) {
        expect(schema.includes(canary), `plaintext "${field}" found in sqlite_schema`).toBe(false);
      }
    });
  });

  it('stores the content it was given — the canaries are really in there', () => {
    return withRawSlot((db) => {
      const repo = new EntryRepository({
        db,
        masterKey: MASTER_KEY,
        vaultId: ensureVaultId(db, randomBytes),
        clock: new HybridLogicalClock(new Uint8Array(16).fill(9), () => Date.now()),
        randomBytes,
        nowMs: () => Date.now(),
      });
      const found = repo.list().find((e) => e.title === CANARIES.title);
      expect(found, 'the canary entry is missing; this test would pass vacuously').toBeDefined();
      expect(repo.get(found!.docId)!.tags).toContain(CANARIES.tag);
    });
  });
});

describe.skipIf(!addonBuilt)('the detectors detect (self-check)', () => {
  it('the file scan finds a canary planted in the container', () => {
    const planted = 'CANARY-PLANTED-FILE-0f2a';
    const bytes = readFileSync(containerPath);
    Buffer.from(planted, 'utf8').copy(bytes, bytes.length - 200);
    writeFileSync(containerPath, bytes);
    expect(fileContains(planted)).toBe(true);

    const restored = readFileSync(containerPath);
    randomFillSync(restored, restored.length - 200, planted.length);
    writeFileSync(containerPath, restored);
    expect(fileContains(planted)).toBe(false);
  });

  it('the cell scan finds a canary written straight to a table', () => {
    const planted = 'CANARY-PLANTED-CELL-73be';
    return withRawSlot((db) => {
      db.exec('CREATE TABLE IF NOT EXISTS leak_probe (v BLOB)');
      db.run('INSERT INTO leak_probe (v) VALUES (?)', [utf8(planted)]);
      expect(cellsContain(dumpEveryCell(db), planted)).toBe(true);
      db.exec('DROP TABLE leak_probe');
      expect(cellsContain(dumpEveryCell(db), planted)).toBe(false);
    });
  });

  it('the schema scan finds a literal baked into a definition', () => {
    const planted = 'CANARY_PLANTED_SCHEMA_c41d';
    return withRawSlot((db) => {
      db.exec(`CREATE VIEW ${planted} AS SELECT 1`);
      const schema = db
        .query('SELECT sql FROM sqlite_schema')
        .map((row) => String(row[0] ?? ''))
        .join('\n');
      expect(schema.includes(planted)).toBe(true);
      db.exec(`DROP VIEW ${planted}`);
    });
  });

  it('the cell scan reads text columns as well as blobs', () => {
    const planted = 'CANARY-PLANTED-TEXT-88ac';
    return withRawSlot((db) => {
      db.exec('CREATE TABLE IF NOT EXISTS text_probe (v TEXT)');
      db.run('INSERT INTO text_probe (v) VALUES (?)', [planted]);
      expect(cellsContain(dumpEveryCell(db), planted)).toBe(true);
      db.exec('DROP TABLE text_probe');
    });
  });
});
