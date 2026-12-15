import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HybridLogicalClock, documentWithText, encodeState } from '@wrenmi/core';
import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';

import { EntryRepository } from './entries.js';
import {
  NotebookRepository,
  NotebookTreeError,
  OPENING_NOTEBOOK_NAME,
  UNCATEGORISED_NOTEBOOK_NAME,
} from './notebooks.js';
import { MAX_NOTEBOOK_DEPTH, isPlaintextIndexTable } from './schema.js';
import { ensureVaultId } from './vault-meta.js';
import { MIGRATIONS, migrate } from './migrations.js';
import { reencryptUnderNewMasterKey } from './rekey.js';
import { verifyRecords } from './verify.js';
import type { SqlDriver } from './driver.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const body = (text: string): Uint8Array => encodeState(documentWithText(text));
const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
const MASTER_KEY = new Uint8Array(32).fill(0x5a);

let workspace = '';
let header: SlotHeader;
const sizesBySlot = new Map<number, SlotSizes>();

type Pool = { path: string; geometry: ContainerGeometry; release: () => void }[];

async function placeIn(
  pool: Pool,
  name: string,
  index: number,
): Promise<{ path: string; slot: ContainerGeometry['slots'][number] }> {
  const { createContainer, acquireContainerLock } = await import('@wrenmi/container');
  const make = (): void => {
    const path = join(workspace, `${name}-${String(pool.length)}`);
    const created = createContainer(randomBytes, { regionBytes: 512 * 1024 });
    writeFileSync(path, created.bytes);
    const lock = acquireContainerLock(path);
    pool.push({ path, geometry: created.geometry, release: () => lock?.release() });
  };
  if (pool.length === 0) make();
  const perContainer = pool[0]!.geometry.slots.length;
  while (pool.length <= Math.floor(index / perContainer)) make();
  const container = pool[Math.floor(index / perContainer)]!;
  return { path: container.path, slot: container.geometry.slots[index % perContainer]! };
}

const containers: Pool = [];

const spares: Pool = [];
let spareHeader: SlotHeader;
const spareSizesBySlot = new Map<number, SlotSizes>();

beforeAll(async () => {
  if (!addonBuilt) return;
  const { newSlotHeader } = await import('@wrenmi/container');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'notebooks-'));
  header = newSlotHeader(randomBytes, MASTER_KEY, Date.now());
  spareHeader = newSlotHeader(randomBytes, MASTER_KEY, Date.now());
});

afterAll(() => {
  for (const container of [...containers, ...spares]) container.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

async function withRepos<T>(
  slotIndex: number,
  run: (books: NotebookRepository, entries: EntryRepository, db: SqlDriver) => T,
): Promise<T> {
  const { withMountedSlot } = await import('@wrenmi/container');
  const place = await placeIn(containers, 'container', slotIndex);
  const { result, sizes } = await withMountedSlot(
    {
      path: place.path,
      slot: place.slot,
      header,
      sizes: sizesBySlot.get(slotIndex) ?? { dbSize: 0, walSize: 0, journalSize: 0 },
    },
    (slot) => {
      const db = slot as unknown as SqlDriver;
      migrate(db);
      const vaultId = ensureVaultId(db, randomBytes);
      let ticks = 0;
      const shared = {
        db,
        masterKey: MASTER_KEY,
        vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(3), () => 1_756_000_000_000 + ticks++),
        randomBytes,
        nowMs: () => 1_756_000_000_000 + ticks,
      };
      const entries = new EntryRepository(shared);
      return run(new NotebookRepository({ ...shared, entries }), entries, db);
    },
  );
  sizesBySlot.set(slotIndex, sizes);
  return result as T;
}

async function withSpareRepos<T>(
  slotIndex: number,
  run: (books: NotebookRepository, entries: EntryRepository, db: SqlDriver) => T,
): Promise<T> {
  const { withMountedSlot } = await import('@wrenmi/container');
  const place = await placeIn(spares, 'spare', slotIndex);
  const { result, sizes } = await withMountedSlot(
    {
      path: place.path,
      slot: place.slot,
      header: spareHeader,
      sizes: spareSizesBySlot.get(slotIndex) ?? { dbSize: 0, walSize: 0, journalSize: 0 },
    },
    (slot) => {
      const db = slot as unknown as SqlDriver;
      migrate(db);
      const vaultId = ensureVaultId(db, randomBytes);
      let ticks = 0;
      const shared = {
        db,
        masterKey: MASTER_KEY,
        vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(4), () => 1_756_000_000_000 + ticks++),
        randomBytes,
        nowMs: () => 1_756_000_000_000 + ticks,
      };
      const entries = new EntryRepository(shared);
      return run(new NotebookRepository({ ...shared, entries }), entries, db);
    },
  );
  spareSizesBySlot.set(slotIndex, sizes);
  return result as T;
}

describe.skipIf(!addonBuilt)('the notebook tree', () => {
  it('round-trips a name through seal and open', async () => {
    const names = await withRepos(1, (books) => {
      books.create({ title: 'Personal', parentId: null });
      books.create({ title: 'Travel', parentId: null });
      return books.list().map((n) => n.title);
    });
    expect([...names].sort()).toEqual(['Personal', 'Travel']);
  });

  it('writes no notebook name into the database in the clear', async () => {
    const leaked = await withRepos(1, (books, _entries, db) => {
      books.create({ title: 'appointment with the lawyer', parentId: null });
      const tables = db
        .query("SELECT name FROM sqlite_master WHERE type = 'table'")
        .map((row) => String(row[0]))
        .filter((name) => !isPlaintextIndexTable(name) && !name.startsWith('sqlite_'));

      const found: string[] = [];
      for (const table of tables) {
        for (const row of db.query(`SELECT * FROM "${table}"`)) {
          for (const cell of row) {
            const text =
              cell instanceof Uint8Array ? new TextDecoder().decode(cell) : String(cell ?? '');
            if (text.includes('lawyer')) found.push(table);
          }
        }
      }
      return found;
    });
    expect(leaked).toEqual([]);
  });

  it('nests to ten levels', async () => {
    const parent = await withRepos(2, (books) => {
      let at: ReturnType<typeof books.create> | null = null;
      for (let level = 1; level <= MAX_NOTEBOOK_DEPTH; level += 1) {
        at = books.create({ title: `Level ${String(level)}`, parentId: at });
      }
      return books.list().find((n) => String(n.docId) === String(at))?.parentId;
    });
    expect(parent).not.toBeNull();
    expect(MAX_NOTEBOOK_DEPTH).toBe(10);
  });

  it('refuses an eleventh level, made or moved there', async () => {
    const refusals = await withRepos(3, (books) => {
      let at: ReturnType<typeof books.create> | null = null;
      for (let level = 1; level <= MAX_NOTEBOOK_DEPTH; level += 1) {
        at = books.create({ title: `Level ${String(level)}`, parentId: at });
      }
      const loose = books.create({ title: 'Loose', parentId: null });
      const attempt = (act: () => unknown) => {
        try {
          act();
          return 'allowed';
        } catch (error) {
          return error instanceof NotebookTreeError ? error.reason : 'wrong error';
        }
      };
      return [
        attempt(() => books.create({ title: 'Eleven', parentId: at })),
        attempt(() => books.move(loose, at)),
      ];
    });
    expect(refusals).toEqual(['too-deep', 'too-deep']);
  });

  it('refuses a parent that does not exist', async () => {
    const refusal = await withRepos(4, (books) => {
      try {
        books.create({ title: 'Orphan', parentId: new Uint8Array(16).fill(0xee) });
        return 'allowed';
      } catch (error) {
        return error instanceof NotebookTreeError ? error.reason : 'wrong error';
      }
    });
    expect(refusal).toBe('no-such-parent');
  });

  it('refuses to move a notebook into itself', async () => {
    const refusal = await withRepos(5, (books) => {
      const one = books.create({ title: 'Personal', parentId: null });
      try {
        books.move(one, one);
        return 'allowed';
      } catch (error) {
        return error instanceof NotebookTreeError ? error.reason : 'wrong error';
      }
    });
    expect(refusal).toBe('cycle');
  });

  it('refuses to move a notebook into its own descendant', async () => {
    const refusal = await withRepos(6, (books) => {
      const parent = books.create({ title: 'Travel', parentId: null });
      const child = books.create({ title: 'Ideas', parentId: parent });
      try {
        books.move(parent, child);
        return 'allowed';
      } catch (error) {
        return error instanceof NotebookTreeError ? error.reason : 'wrong error';
      }
    });
    expect(refusal).toBe('cycle');
  });

  it('refuses a move that would bury the children past the limit', async () => {
    const outcome = await withRepos(7, (books) => {
      const a = books.create({ title: 'A', parentId: null });
      books.create({ title: 'A2', parentId: a });
      let b: ReturnType<typeof books.create> | null = null;
      for (let level = 1; level < MAX_NOTEBOOK_DEPTH; level += 1) {
        b = books.create({ title: `B${String(level)}`, parentId: b });
      }
      books.move(books.create({ title: 'Lone', parentId: null }), b);
      try {
        books.move(a, b);
        return 'allowed';
      } catch (error) {
        return error instanceof NotebookTreeError ? error.reason : 'wrong error';
      }
    });
    expect(outcome).toBe('too-deep');
  });

  it('puts an entry in a notebook, and reports it on the summary', async () => {
    const placed = await withRepos(2, (books, entries) => {
      const book = books.create({ title: 'Daily notes', parentId: null });
      const entry = entries.create({ title: 'Odds and ends', bodyState: body('rain') });
      books.placeEntry(entry, book);
      const summary = entries.list().find((e) => String(e.docId) === String(entry));
      return String(summary?.notebookId) === String(book);
    });
    expect(placed).toBe(true);
  });

  it('leaves an entry written before notebooks existed at the top of the tree', async () => {
    const where = await withRepos(3, (_books, entries) => {
      const entry = entries.create({ title: 'Older', bodyState: body('x') });
      return entries.list().find((e) => String(e.docId) === String(entry))?.notebookId;
    });
    expect(where).toBeNull();
  });

  it('deleting a notebook takes everything in it to the trash', async () => {
    const after = await withRepos(4, (books, entries) => {
      const top = books.create({ title: 'Travel', parentId: null });
      const inner = books.create({ title: 'Ideas', parentId: top });
      const deeper = books.create({ title: 'Europe', parentId: inner });
      const entry = entries.create({
        title: 'Packing list',
        bodyState: body('socks'),
        notebookId: deeper,
      });
      const elsewhere = entries.create({
        title: 'Untouched',
        bodyState: body('x'),
        notebookId: top,
      });

      books.remove(inner);
      const live = books.list();
      const trashed = books.list({ deleted: true });
      const summary = entries.list({ deleted: true }).find((e) => String(e.docId) === String(entry));
      return {
        parentKept: live.some((n) => String(n.docId) === String(top)),
        gone: live.every((n) => String(n.docId) !== String(inner)),
        subtreeGone: live.every((n) => String(n.docId) !== String(deeper)),
        bothInTheTrash: trashed.length === 2,
        entryInTheTrash: summary !== undefined,
        stillPlaced: String(summary?.notebookId) === String(deeper),
        neighbourUntouched: entries
          .list()
          .some((e) => String(e.docId) === String(elsewhere)),
      };
    });
    expect(after).toEqual({
      parentKept: true,
      gone: true,
      subtreeGone: true,
      bothInTheTrash: true,
      entryInTheTrash: true,
      stillPlaced: true,
      neighbourUntouched: true,
    });
  });

  it('takes a trashed entry out of the search index', async () => {
    const hits = await withRepos(4, (books, entries) => {
      const book = books.create({ title: 'Swept', parentId: null });
      entries.create({
        title: 'Aardvark',
        bodyState: body('pangolin'),
        notebookId: book,
      });
      books.remove(book);
      return entries.search('pangolin').length;
    });
    expect(hits).toBe(0);
  });

  it('restores exactly what the delete took, and nothing else', async () => {
    const got = await withRepos(5, (books, entries) => {
      const top = books.create({ title: 'Work', parentId: null });
      const inner = books.create({ title: 'Notes', parentId: top });
      const swept = entries.create({ title: 'Swept', bodyState: body('x'), notebookId: inner });
      const ownTrash = entries.create({ title: 'Mine', bodyState: body('y'), notebookId: inner });
      entries.softDelete(ownTrash);

      books.remove(top);
      books.restore(top);

      const live = entries.list().map((e) => String(e.docId));
      const trashed = entries.list({ deleted: true }).map((e) => String(e.docId));
      const liveBooks = books.list().map((n) => String(n.docId));
      return {
        notebooksBack: liveBooks.includes(String(top)) && liveBooks.includes(String(inner)),
        sweptBack: live.includes(String(swept)),
        ownTrashLeftAlone: trashed.includes(String(ownTrash)),
      };
    });
    expect(got).toEqual({ notebooksBack: true, sweptBack: true, ownTrashLeftAlone: true });
  });

  it('brings back the ancestors a restored notebook needs', async () => {
    const got = await withRepos(5, (books, entries) => {
      const top = books.create({ title: 'Outer', parentId: null });
      const inner = books.create({ title: 'Inner', parentId: top });
      const sibling = entries.create({ title: 'In the outer', bodyState: body('x'), notebookId: top });

      books.remove(top);
      books.restore(inner);

      const live = books.list().map((n) => String(n.docId));
      return {
        ancestorBack: live.includes(String(top)),
        askedForBack: live.includes(String(inner)),
        outerContentsLeft: entries
          .list({ deleted: true })
          .some((e) => String(e.docId) === String(sibling)),
      };
    });
    expect(got).toEqual({ ancestorBack: true, askedForBack: true, outerContentsLeft: true });
  });

  it('counts what a delete would take, one level down and rolled up', async () => {
    const got = await withRepos(5, (books, entries) => {
      const top = books.create({ title: 'Travel', parentId: null });
      const ideas = books.create({ title: 'Ideas', parentId: top });
      const europe = books.create({ title: 'Europe', parentId: ideas });
      const plans = books.create({ title: 'Plans', parentId: top });
      entries.create({ title: 'a', bodyState: body('x'), notebookId: top });
      entries.create({ title: 'b', bodyState: body('x'), notebookId: ideas });
      entries.create({ title: 'c', bodyState: body('x'), notebookId: europe });
      entries.create({ title: 'd', bodyState: body('x'), notebookId: plans });
      const already = entries.create({ title: 'e', bodyState: body('x'), notebookId: plans });
      entries.softDelete(already);

      return books.contentsOf(top);
    });
    expect(got.directEntries).toBe(1);
    expect(got.totalEntries).toBe(4);
    expect(got.descendants.map((c) => [c.title, c.depth, c.entries])).toEqual([
      ['Ideas', 1, 1],
      ['Europe', 2, 1],
      ['Plans', 1, 1],
    ]);
  });

  it('removes a trashed notebook and what was trashed with it, leaving no row', async () => {
    const got = await withRepos(5, (books, entries, db) => {
      const book = books.create({ title: 'appointment with the lawyer', parentId: null });
      const entry = entries.create({ title: 'Gone', bodyState: body('x'), notebookId: book });
      books.remove(book);
      const swept = books.purge(book);
      for (const id of swept ?? []) entries.purge(id);

      return {
        swept: (swept ?? []).map((id) => String(id)),
        entry: String(entry),
        inTheTrash: books.list({ deleted: true }).some((n) => String(n.docId) === String(book)),
        live: books.list().some((n) => String(n.docId) === String(book)),
        rows: [
          db.query('SELECT count(*) FROM notebooks WHERE doc_id = ?', [book])[0]?.[0],
          db.query('SELECT count(*) FROM entries WHERE doc_id = ?', [entry])[0]?.[0],
        ],
      };
    });
    expect(got.swept).toEqual([got.entry]);
    expect(got.inTheTrash).toBe(false);
    expect(got.live).toBe(false);
    expect(got.rows).toEqual([0, 0]);
  });

  it('drops, on the way to version 22, the rows an earlier build kept for what it deleted for good', async () => {
    const got = await withRepos(10, (books, entries, db) => {
      const keptBook = books.create({ title: 'Kept', parentId: null });
      const goneBook = books.create({ title: 'Gone', parentId: null });
      const kept = entries.create({ title: 'kept', bodyState: body('x'), notebookId: keptBook });
      const trashed = entries.create({ title: 'trashed', bodyState: body('x'), notebookId: keptBook });
      entries.softDelete(trashed);
      const gone = entries.create({ title: 'gone', bodyState: body('x'), notebookId: keptBook });
      db.run('UPDATE entries SET deleted_at = 1, purged_at = 2 WHERE doc_id = ?', [gone]);
      db.run('UPDATE notebooks SET deleted_at = 1, purged_at = 2 WHERE doc_id = ?', [goneBook]);
      db.run(
        `INSERT INTO fields (field_id, definition_enc, position, hlc_ts_ms, hlc_counter, hlc_device_id,
                             key_epoch, deleted_at, purged_at, server_seq, dirty, created_at, updated_at)
         VALUES (?, ?, 0, 0, 0, ?, 0, 1, 2, NULL, 1, 0, 0)`,
        [new Uint8Array(16).fill(9), new Uint8Array(40), new Uint8Array(16)],
      );
      db.exec('PRAGMA user_version = 21');
      const result = migrate(db);

      const count = (sql: string, params: readonly Uint8Array[] = []): unknown => db.query(sql, params)[0]?.[0];
      return {
        applied: result.applied,
        entries: count('SELECT count(*) FROM entries WHERE doc_id IN (?, ?, ?)', [kept, trashed, gone]),
        keptIsThere: entries.get(kept) !== null,
        inTheTrash: entries.list({ deleted: true }).map((e) => e.title),
        notebooks: count('SELECT count(*) FROM notebooks WHERE doc_id IN (?, ?)', [keptBook, goneBook]),
        fields: count('SELECT count(*) FROM fields'),
        marked: ['entries', 'notebooks', 'fields'].map((table) => count(`SELECT count(*) FROM ${table} WHERE purged_at IS NOT NULL`)),
      };
    });
    expect(got.applied).toEqual([MIGRATIONS.find((m) => m.version === 22)!.name]);
    expect(got.entries).toBe(2);
    expect(got.keptIsThere).toBe(true);
    expect(got.inTheTrash).toEqual(['trashed']);
    expect(got.notebooks).toBe(1);
    expect(got.fields).toBe(0);
    expect(got.marked).toEqual([0, 0, 0]);
  });

  it('writes an entry into its notebook in one statement', async () => {
    const placed = await withRepos(5, (books, entries) => {
      const book = books.create({ title: 'One go', parentId: null });
      const entry = entries.create({ title: 'Straight in', bodyState: body('x'), notebookId: book });
      const summary = entries.list().find((e) => String(e.docId) === String(entry));
      return String(summary?.notebookId) === String(book);
    });
    expect(placed).toBe(true);
  });

  it('names a vault\u2019s first notebook once, and adopts it after that', async () => {
    const got = await withRepos(0, (books) => {
      const first = books.ensureHome();
      const again = books.ensureHome();
      const found = books.list().find((n) => String(n.docId) === String(first));
      return {
        same: String(first) === String(again),
        title: found?.title,
        atTheTop: found?.parentId === null,
        onlyOne: books.list().length,
      };
    });
    expect(got).toEqual({
      same: true,
      title: OPENING_NOTEBOOK_NAME,
      atTheTop: true,
      onlyOne: 1,
    });
  });

  it('refuses to place an entry in a notebook that is not there', async () => {
    const refusal = await withRepos(5, (books, entries) => {
      const entry = entries.create({ title: 'Homeless', bodyState: body('x') });
      try {
        books.placeEntry(entry, new Uint8Array(16).fill(0x9f));
        return 'allowed';
      } catch (error) {
        return error instanceof NotebookTreeError ? error.reason : 'wrong error';
      }
    });
    expect(refusal).toBe('no-such-parent');
  });

  it('refuses a notebook nobody made, by name, for the create route', async () => {
    const refusal = await withRepos(5, (books) => {
      try {
        books.requireLive(new Uint8Array(16).fill(0x7c));
        return 'allowed';
      } catch (error) {
        return error instanceof NotebookTreeError ? error.reason : 'wrong error';
      }
    });
    expect(refusal).toBe('no-such-notebook');
  });

  it('renames without moving', async () => {
    const got = await withRepos(6, (books) => {
      const top = books.create({ title: 'Personal', parentId: null });
      const child = books.create({ title: 'Daily', parentId: top });
      books.rename(child, 'Daily notes');
      const found = books.list().find((n) => String(n.docId) === String(child));
      return { title: found?.title, parent: String(found?.parentId) === String(top) };
    });
    expect(got).toEqual({ title: 'Daily notes', parent: true });
  });
});

describe.skipIf(!addonBuilt)('the notebook orphans land in', () => {
  it('puts an entry restored out of a deleted notebook into Uncategorised', async () => {
    const got = await withSpareRepos(0, (books, entries) => {
      const book = books.create({ title: 'Travel', parentId: null });
      const entry = entries.create({
        title: 'Packing list',
        bodyState: body('socks'),
        notebookId: book,
      });
      books.remove(book);
      entries.restore(entry);
      const into = books.adopt(entry);

      const summary = entries.list().find((e) => String(e.docId) === String(entry));
      const landed = books.list().find((n) => String(n.docId) === String(into));
      return {
        moved: String(summary?.notebookId) === String(into),
        title: landed?.title,
        role: landed?.role,
        original: books.list({ deleted: true }).some((n) => String(n.docId) === String(book)),
      };
    });
    expect(got).toEqual({
      moved: true,
      title: UNCATEGORISED_NOTEBOOK_NAME,
      role: 'uncategorised',
      original: true,
    });
  });

  it('does nothing at all when the entry still has a live notebook', async () => {
    const got = await withSpareRepos(0, (books, entries) => {
      const book = books.create({ title: 'Work', parentId: null });
      const entry = entries.create({ title: 'Notes', bodyState: body('x'), notebookId: book });
      entries.softDelete(entry);
      entries.restore(entry);
      const into = books.adopt(entry);
      const summary = entries.list().find((e) => String(e.docId) === String(entry));
      return { into, stayed: String(summary?.notebookId) === String(book) };
    });
    expect(got.into).toBeNull();
    expect(got.stayed).toBe(true);
  });

  it("is told apart from a notebook the user happened to call the same thing", async () => {
    const got = await withSpareRepos(1, (books) => {
      const shelter = books.ensureUncategorised();
      const mine = books.create({ title: UNCATEGORISED_NOTEBOOK_NAME, parentId: null });

      books.rename(mine, 'Mine after all');
      books.requireCanHoldNewEntry(mine);

      return {
        twoByName: books.list().filter((n) => n.docId !== undefined).length >= 2,
        again: String(books.ensureUncategorised()) === String(shelter),
        roled: books
          .list()
          .filter((n) => n.role === 'uncategorised')
          .map((n) => String(n.docId)),
        shelter: String(shelter),
      };
    });
    expect(got.again).toBe(true);
    expect(got.roled).toEqual([got.shelter]);
  });

  it('brings a trashed one back rather than making a second', async () => {
    const got = await withSpareRepos(2, (books, entries) => {
      const first = books.ensureUncategorised();
      const kept = entries.create({ title: 'Stray', bodyState: body('x'), notebookId: first });
      books.remove(first);
      const again = books.ensureUncategorised();
      const live = books.list().filter((n) => n.role === 'uncategorised');
      return {
        same: String(again) === String(first),
        liveCount: live.length,
        entryStillTrashed: entries
          .list({ deleted: true })
          .some((e) => String(e.docId) === String(kept)),
      };
    });
    expect(got).toEqual({ same: true, liveCount: 1, entryStillTrashed: true });
  });

  it('is never what ensureHome picks while an ordinary notebook exists', async () => {
    const got = await withSpareRepos(3, (books) => {
      const loose = books.ensureUncategorised();
      const ordinary = books.create({ title: 'Journal', parentId: null });
      return {
        home: String(books.ensureHome()) === String(ordinary),
        notLoose: String(books.ensureHome()) !== String(loose),
      };
    });
    expect(got).toEqual({ home: true, notLoose: true });
  });

  it('makes a fresh notebook rather than pick it, when it is the only one left', async () => {
    const got = await withSpareRepos(4, (books) => {
      const loose = books.ensureUncategorised();
      const home = books.ensureHome();
      const made = books.list().find((n) => String(n.docId) === String(home));
      return {
        notLoose: String(home) !== String(loose),
        title: made?.title,
        role: made?.role,
        stable: String(books.ensureHome()) === String(home),
      };
    });
    expect(got).toEqual({
      notLoose: true,
      title: OPENING_NOTEBOOK_NAME,
      role: null,
      stable: true,
    });
  });

  it('refuses a rename, a notebook inside it, and an entry started in it', async () => {
    const refusals = await withSpareRepos(6, (books) => {
      const loose = books.ensureUncategorised();
      const reasonOf = (run: () => void): string => {
        try {
          run();
          return 'allowed';
        } catch (error) {
          return error instanceof NotebookTreeError ? error.reason : 'wrong error';
        }
      };
      return {
        rename: reasonOf(() => books.rename(loose, 'Holidays')),
        inside: reasonOf(() => books.create({ title: 'Inside it', parentId: loose })),
        entry: reasonOf(() => books.requireCanHoldNewEntry(loose)),
      };
    });
    expect(refusals).toEqual({
      rename: 'system-notebook',
      inside: 'system-notebook',
      entry: 'system-notebook',
    });
  });

  it('refuses none of the things that are not making or naming it', async () => {
    const got = await withSpareRepos(7, (books, entries) => {
      const loose = books.ensureUncategorised();
      const work = books.create({ title: 'Work', parentId: null });
      const entry = entries.create({ title: 'Rescued', bodyState: body('x'), notebookId: work });

      books.placeEntry(entry, loose);
      const landed = entries.list().find((e) => String(e.docId) === String(entry));

      books.move(loose, work);
      books.requireLive(loose);

      entries.update(entry, { title: 'Renamed' });
      books.placeEntry(entry, work);
      const after = entries.list().find((e) => String(e.docId) === String(entry));

      return {
        movedIn: String(landed?.notebookId) === String(loose),
        shelterMoved: String(books.list().find((n) => n.role === 'uncategorised')?.parentId) ===
          String(work),
        renamed: after?.title,
        movedOut: String(after?.notebookId) === String(work),
      };
    });
    expect(got).toEqual({
      movedIn: true,
      shelterMoved: true,
      renamed: 'Renamed',
      movedOut: true,
    });
  });

  it('adopts an entry written before notebooks existed', async () => {
    const got = await withSpareRepos(5, (books, entries) => {
      const entry = entries.create({ title: 'Older', bodyState: body('x') });
      const into = books.adopt(entry);
      const summary = entries.list().find((e) => String(e.docId) === String(entry));
      return { adopted: into !== null, moved: String(summary?.notebookId) === String(into) };
    });
    expect(got).toEqual({ adopted: true, moved: true });
  });
});

describe.skipIf(!addonBuilt)('the order a person puts notebooks in (2026-11-11)', () => {
  const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

  it('orders a level as sent, keeps an unplaced one after the placed, and forgets a place on a move', async () => {
    const outcome = await withRepos(8, (books) => {
      const top = books.create({ title: 'Ordered top', parentId: null });
      const a = books.create({ title: 'A', parentId: top });
      const b = books.create({ title: 'B', parentId: top });
      const c = books.create({ title: 'C', parentId: top });
      books.place(c, top, [c, a]);
      const placed = books.list().filter((n) => n.parentId !== null && hex(n.parentId) === hex(top));
      const order = Object.fromEntries(placed.map((n) => [n.title, n.position]));
      books.move(b, null);
      const moved = books.list().find((n) => hex(n.docId) === hex(b));
      return { order, moved: moved === undefined ? 'absent' : moved.position };
    });
    expect(outcome.order).toEqual({ C: 0, A: 1, B: 2 });
    expect(outcome.moved).toBeNull();
  });

  it('moves while it places, and refuses what a move refuses without changing anything', async () => {
    const outcome = await withRepos(8, (books) => {
      const here = books.create({ title: 'Placed from', parentId: null });
      const there = books.create({ title: 'Placed into', parentId: null });
      const inner = books.create({ title: 'Placed inner', parentId: here });
      books.place(inner, there, [inner]);
      const parentOf = (id: Uint8Array) => {
        const found = books.list().find((n) => hex(n.docId) === hex(id));
        return found?.parentId == null ? null : hex(found.parentId);
      };
      const movedTo = parentOf(inner);
      let refusal = '';
      try {
        books.place(there, inner, [there]);
      } catch (error) {
        refusal = error instanceof NotebookTreeError ? error.reason : 'other';
      }
      return { movedTo, there: hex(there), refusal, thereStill: parentOf(there) };
    });
    expect(outcome.movedTo).toBe(outcome.there);
    expect(outcome.refusal).toBe('cycle');
    expect(outcome.thereStill).toBeNull();
  });

  it('keeps the order sealed, re-sealed by a key change and read by Check this journal', async () => {
    const outcome = await withRepos(9, (books, _entries, db) => {
      const a = books.create({ title: 'Sealed A', parentId: null });
      const b = books.create({ title: 'Sealed B', parentId: null });
      books.place(b, null, [b, a]);
      const raw = db.query('SELECT position_enc FROM notebooks WHERE doc_id = ?', [b])[0]?.[0] as Uint8Array;
      const vaultId = ensureVaultId(db, randomBytes);
      const next = new Uint8Array(32).fill(0x5b);
      reencryptUnderNewMasterKey({ db, oldMasterKey: MASTER_KEY, newMasterKey: next, vaultId, keyEpoch: 1, randomBytes });
      const verified = verifyRecords({ db, masterKey: next, vaultId });
      let tick = 0;
      const rotated = new NotebookRepository({
        db,
        masterKey: next,
        vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(9), () => 1_770_000_000_000 + tick++),
        randomBytes,
        nowMs: () => 1_770_000_000_000,
        entries: new EntryRepository({ db, masterKey: next, vaultId, clock: new HybridLogicalClock(new Uint8Array(16).fill(9), () => 1_770_000_000_000 + tick++), randomBytes, nowMs: () => 1_770_000_000_000 }),
      });
      const order = rotated
        .list()
        .filter((n) => n.title.startsWith('Sealed'))
        .map((n) => [n.title, n.position]);
      db.run('UPDATE notebooks SET position_enc = ? WHERE doc_id = ?', [new Uint8Array(64).fill(1), a]);
      const broken = verifyRecords({ db, masterKey: next, vaultId }).problems.map((p) => p.kind);
      const unreadable = rotated.list().find((n) => hex(n.docId) === hex(a))?.position;
      return { plain: [...raw].every((byte) => byte >= 0x30 && byte <= 0x39), problems: verified.problems, order, broken, unreadable };
    });
    expect(outcome.plain).toBe(false);
    expect(outcome.problems).toEqual([]);
    expect(Object.fromEntries(outcome.order)).toEqual({ 'Sealed B': 0, 'Sealed A': 1 });
    expect(outcome.broken).toContain('notebook-position');
    expect(outcome.unreadable).toBeNull();
  });
});
