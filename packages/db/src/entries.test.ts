import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  HybridLogicalClock,
  documentFrom,
  documentWithText,
  encodeState,
  textOf,
  utf8,
} from '@wrenmi/core';
import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';

import { EntryRepository } from './entries.js';
import { isPlaintextIndexTable } from './schema.js';
import { ensureVaultId } from './vault-meta.js';
import { migrate } from './migrations.js';
import type { SqlDriver } from './driver.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const body = (text: string): Uint8Array => encodeState(documentWithText(text));

const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
const MASTER_KEY = new Uint8Array(32).fill(0x5a);

let workspace = '';
const containers: { path: string; geometry: ContainerGeometry; release: () => void }[] = [];

async function containersPlaceFor(index: number): Promise<{ path: string; slot: ContainerGeometry['slots'][number] }> {
  const { createContainer, acquireContainerLock } = await import('@wrenmi/container');
  const make = (): void => {
    const path = join(workspace, `container-${String(containers.length)}`);
    const created = createContainer(randomBytes, { regionBytes: 512 * 1024 });
    writeFileSync(path, created.bytes);
    const lock = acquireContainerLock(path);
    containers.push({ path, geometry: created.geometry, release: () => lock?.release() });
  };
  if (containers.length === 0) make();
  const perContainer = containers[0]!.geometry.slots.length;
  while (containers.length <= Math.floor(index / perContainer)) make();
  const container = containers[Math.floor(index / perContainer)]!;
  return { path: container.path, slot: container.geometry.slots[index % perContainer]! };
}
let header: SlotHeader;
const sizesBySlot = new Map<number, SlotSizes>();

beforeAll(async () => {
  if (!addonBuilt) return;
  const { newSlotHeader } = await import(
    '@wrenmi/container'
  );
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'entries-'));

  header = newSlotHeader(randomBytes, MASTER_KEY, Date.now());

});

afterAll(() => {
  for (const container of containers) container.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

async function withRepo<T>(
  slotIndex: number,
  body: (repo: EntryRepository, db: SqlDriver) => T,
): Promise<T> {
  const { withMountedSlot } = await import('@wrenmi/container');
  const place = await containersPlaceFor(slotIndex);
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
      const repo = new EntryRepository({
        db,
        masterKey: MASTER_KEY,
        vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(3), () => 1_756_000_000_000 + ticks++),
        randomBytes,
        nowMs: () => 1_756_000_000_000 + ticks,
      });
      return body(repo, db);
    },
  );
  sizesBySlot.set(slotIndex, sizes);
  return result as T;
}

describe.skipIf(!addonBuilt)('EntryRepository', () => {
  it('round-trips an entry through seal and open', async () => {
    const got = await withRepo(0, (repo) => {
      const docId = repo.create({
        title: 'A day in the mountains',
        bodyState: body('It rained the whole way up.'),
        tags: ['travel', 'weather'],
      });
      return repo.get(docId);
    });

    expect(got?.title).toBe('A day in the mountains');
    expect(textOf(documentFrom(got!.bodyState))).toBe('It rained the whole way up.');
    expect([...(got?.tags ?? [])].sort()).toEqual(['travel', 'weather']);
    expect(got?.deletedAt).toBeNull();
  });

  it('stamps every write with an HLC', async () => {
    const stamps = await withRepo(1, (repo) => {
      const docId = repo.create({ title: 'one', bodyState: body('x') });
      const created = repo.stampOf(docId);
      repo.update(docId, { title: 'two' });
      const updated = repo.stampOf(docId);
      repo.softDelete(docId);
      const deleted = repo.stampOf(docId);
      return { created, updated, deleted };
    });

    expect(stamps.created).not.toBeNull();
    expect(stamps.updated!.wallMs).toBeGreaterThan(stamps.created!.wallMs);
    expect(stamps.deleted!.wallMs).toBeGreaterThan(stamps.updated!.wallMs);
  });

  it('re-stamps an edit that changes only tags', async () => {
    const moved = await withRepo(2, (repo) => {
      const docId = repo.create({ title: 'tagged', bodyState: body('x'), tags: ['a'] });
      const before = repo.stampOf(docId);
      repo.update(docId, { tags: ['a', 'b'] });
      const after = repo.stampOf(docId);
      return { before, after, tags: repo.get(docId)?.tags };
    });
    expect(moved.after!.wallMs).toBeGreaterThan(moved.before!.wallMs);
    expect([...(moved.tags ?? [])].sort()).toEqual(['a', 'b']);
  });

  it('keeps a tombstoned row and hides it from the list', async () => {
    const outcome = await withRepo(3, (repo, db) => {
      const kept = repo.create({ title: 'kept', bodyState: body('x') });
      const gone = repo.create({ title: 'gone', bodyState: body('y') });
      const deleted = repo.softDelete(gone);
      return {
        deleted,
        listed: repo.list().map((e) => e.title),
        stillThere: repo.get(gone) !== null,
        rows: db.query('SELECT count(*) FROM entries')[0]?.[0],
        kept,
      };
    });

    expect(outcome.deleted).toBe(true);
    expect(outcome.listed).toEqual(['kept']);
    expect(outcome.stillThere).toBe(true);
    expect(outcome.rows).toBe(2);
  });

  it('reports false rather than pretending, when the row is not there', async () => {
    const missing = randomBytes(16);
    const outcome = await withRepo(4, (repo) => ({
      updated: repo.update(missing, { title: 'x' }),
      deleted: repo.softDelete(missing),
      got: repo.get(missing),
    }));
    expect(outcome.updated).toBe(false);
    expect(outcome.deleted).toBe(false);
    expect(outcome.got).toBeNull();
  });

  it('restores a tombstone', async () => {
    const outcome = await withRepo(5, (repo) => {
      const docId = repo.create({ title: 'back', bodyState: body('x') });
      repo.softDelete(docId);
      const restored = repo.restore(docId);
      return { restored, listed: repo.list().map((e) => e.title), twice: repo.restore(docId) };
    });
    expect(outcome.restored).toBe(true);
    expect(outcome.listed).toEqual(['back']);
    expect(outcome.twice).toBe(false);
  });

  it('takes the entry\'s links to its files with its row, and leaves another entry\'s', async () => {
    const outcome = await withRepo(4, (repo, db) => {
      const gone = repo.create({ title: 'gone', bodyState: body('one'), tags: [] });
      const kept = repo.create({ title: 'kept', bodyState: body('two'), tags: [] });
      const file = randomBytes(16);
      for (const docId of [gone, kept]) db.run('INSERT INTO entry_blobs (doc_id, blob_id) VALUES (?, ?)', [docId, file]);
      repo.softDelete(gone);
      repo.purge(gone);
      const left = {
        ofGone: db.query('SELECT count(*) FROM entry_blobs WHERE doc_id = ?', [gone])[0]?.[0],
        ofKept: db.query('SELECT count(*) FROM entry_blobs WHERE doc_id = ?', [kept])[0]?.[0],
      };
      repo.softDelete(kept);
      repo.purge(kept);
      return left;
    });
    expect(outcome).toEqual({ ofGone: 0, ofKept: 1 });
  });

  it('removes the entry on a purge: no row of it, no tag, nothing found', async () => {
    const canary = 'CANARY-PURGED-3d5f';
    const outcome = await withRepo(4, (repo, db) => {
      const docId = repo.create({
        title: canary,
        bodyState: body(`${canary}-body`),
        tags: [`${canary}-tag`],
      });
      repo.softDelete(docId);
      const purged = repo.purge(docId);

      const haystack: number[] = [];
      const tables = db
        .query("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .map((r) => String(r[0]))
        .filter((name) => !isPlaintextIndexTable(name));
      for (const table of tables) {
        for (const row of db.query(`SELECT * FROM "${table.replace(/"/g, '""')}"`)) {
          for (const cell of row) {
            if (cell instanceof Uint8Array) haystack.push(...cell);
            else if (cell !== null) haystack.push(...utf8(String(cell)));
          }
        }
      }

      return {
        purged,
        again: repo.purge(docId),
        got: repo.get(docId),
        restored: repo.restore(docId),
        updated: repo.update(docId, { title: 'back from the dead' }),
        inTrash: repo.list({ deleted: true }).length,
        listed: repo.list().length,
        found: repo.search(canary).length,
        rows: db.query('SELECT count(*) FROM entries')[0]?.[0],
        tagRows: db.query('SELECT count(*) FROM entry_tags WHERE doc_id = ?', [docId])[0]?.[0],
        cells: String.fromCharCode(...haystack),
      };
    });

    expect(outcome.purged).toBe(true);
    expect(outcome.got).toBeNull();
    expect(outcome.inTrash).toBe(0);
    expect(outcome.listed).toBe(0);
    expect(outcome.found).toBe(0);
    expect(outcome.tagRows).toBe(0);
    expect(outcome.restored).toBe(false);
    expect(outcome.updated).toBe(false);
    expect(outcome.again).toBe(false);
    expect(outcome.rows).toBe(0);
    expect(outcome.cells.includes(canary)).toBe(false);
  });

  it('removes an entry that was still live in one step', async () => {
    const outcome = await withRepo(5, (repo, db) => {
      const docId = repo.create({ title: 'straight to the shredder', bodyState: body('x') });
      const purged = repo.purge(docId);
      return {
        purged,
        rows: db.query('SELECT count(*) FROM entries WHERE doc_id = ?', [docId])[0]?.[0],
        found: repo.search('shredder').length,
      };
    });
    expect(outcome.purged).toBe(true);
    expect(outcome.rows).toBe(0);
    expect(outcome.found).toBe(0);
  });

  it('filters by tag without decrypting every row', async () => {
    const found = await withRepo(6, (repo) => {
      repo.create({ title: 'hike', bodyState: body('x'), tags: ['Travel'] });
      repo.create({ title: 'bills', bodyState: body('y'), tags: ['admin'] });
      return repo.listByTag('travel').map((e) => e.title);
    });
    expect(found).toEqual(['hike']);
  });

  it('lists every tag in the vault, once each, live entries only', async () => {
    const listed = await withRepo(6, (repo) => {
      repo.create({ title: 'a', bodyState: body('x'), tags: ['work', 'Travel'] });
      repo.create({ title: 'b', bodyState: body('y'), tags: ['travel', 'home'] });
      const trashed = repo.create({ title: 'c', bodyState: body('z'), tags: ['secret'] });
      repo.softDelete(trashed);
      return repo.tags();
    });

    expect(listed).toContain('home');
    expect(listed).toContain('work');
    expect(listed.filter((t) => t.toLowerCase() === 'travel')).toHaveLength(1);
    expect(listed).not.toContain('secret');
    expect([...listed]).toEqual([...listed].sort());
  });

  it('does not store the same tag twice, however it was typed', async () => {
    const tags = await withRepo(7, (repo, db) => {
      const docId = repo.create({
        title: 'dupes',
        bodyState: body('x'),
        tags: ['Travel', 'travel', '  TRAVEL  '],
      });
      return {
        rows: db.query('SELECT count(*) FROM entry_tags WHERE doc_id = ?', [docId])[0]?.[0],
        read: repo.get(docId)?.tags,
      };
    });
    expect(tags.rows).toBe(1);
    expect(tags.read).toHaveLength(1);
  });

  it('writes no plaintext into any cell of any table', async () => {
    const canaries = [
      'CANARY-TITLE-8f3a',
      'CANARY-BODY-1c9e',
      'CANARY-TAG-77b2',
    ];
    const cells = await withRepo(1, (repo, db) => {
      repo.create({
        title: canaries[0]!,
        bodyState: body(canaries[1]!),
        tags: [canaries[2]!],
      });

      const tables = db
        .query("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .map((r) => String(r[0]))
        .filter((name) => !isPlaintextIndexTable(name));
      const dumped: unknown[] = [];
      for (const table of tables) {
        for (const row of db.query(`SELECT * FROM "${table.replace(/"/g, '""')}"`)) {
          dumped.push(...row);
        }
      }
      return dumped;
    });

    const haystack: number[] = [];
    for (const cell of cells) {
      if (cell instanceof Uint8Array) haystack.push(...cell);
      else if (cell !== null) haystack.push(...utf8(String(cell)));
    }
    const hay = String.fromCharCode(...haystack);
    for (const canary of canaries) {
      expect(hay.includes(canary), `plaintext "${canary}" reached a cell`).toBe(false);
    }
    expect(cells.length).toBeGreaterThan(0);
  });

  it('and the canary search would notice if plaintext DID reach a cell', async () => {
    const found = await withRepo(2, (repo, db) => {
      const canary = 'CANARY-BYPASS-04d1';
      const docId = repo.create({ title: 'ordinary', bodyState: body('x') });
      db.run('UPDATE entries SET title_enc = ? WHERE doc_id = ?', [utf8(canary), docId]);

      const haystack: number[] = [];
      for (const row of db.query('SELECT * FROM entries')) {
        for (const cell of row) {
          if (cell instanceof Uint8Array) haystack.push(...cell);
          else if (cell !== null) haystack.push(...utf8(String(cell)));
        }
      }
      return String.fromCharCode(...haystack).includes(canary);
    });
    expect(found).toBe(true);
  });

  it('cannot open a record belonging to another vault (AAD)', async () => {
    const outcome = await withRepo(0, (repo, db) => {
      const a = repo.create({ title: 'mine', bodyState: body('x') });
      const b = repo.create({ title: 'yours', bodyState: body('y') });
      const stolen = db.query('SELECT title_enc FROM entries WHERE doc_id = ?', [a])[0]?.[0];
      db.run('UPDATE entries SET title_enc = ? WHERE doc_id = ?', [stolen as Uint8Array, b]);
      try {
        repo.get(b);
        return 'opened';
      } catch {
        return 'refused';
      }
    });
    expect(outcome).toBe('refused');
  });
});

describe.skipIf(!addonBuilt)('setting an entry’s dates', () => {
  const MADE = Date.UTC(1994, 5, 7, 20, 30, 0);
  const EDITED = Date.UTC(1994, 5, 8, 9, 5, 0);

  it('writes what it was given, and leaves the entry alone', async () => {
    const dated = await withRepo(0, (repo) => {
      const docId = repo.create({ title: 'written up late', bodyState: body('from a notebook') });
      repo.setDates(docId, { createdAt: MADE, updatedAt: EDITED });
      const got = repo.get(docId);
      return {
        createdAt: got?.createdAt,
        updatedAt: got?.updatedAt,
        title: got?.title,
        text: textOf(documentFrom(got?.bodyState ?? new Uint8Array(0))),
      };
    });
    expect(dated.createdAt).toBe(MADE);
    expect(dated.updatedAt).toBe(EDITED);
    expect(dated.title).toBe('written up late');
    expect(dated.text).toContain('from a notebook');
  });

  it('takes either date alone', async () => {
    const outcome = await withRepo(1, (repo) => {
      const docId = repo.create({ title: 'half dated', bodyState: body('x') });
      const before = repo.get(docId)!;
      repo.setDates(docId, { createdAt: MADE });
      const after = repo.get(docId)!;
      return { madeThen: after.createdAt, editedStill: after.updatedAt === before.updatedAt };
    });
    expect(outcome.madeThen).toBe(MADE);
    expect(outcome.editedStill).toBe(true);
  });

  it('stamps the clock although it does not stamp updated_at', async () => {
    const stamps = await withRepo(2, (repo) => {
      const docId = repo.create({ title: 'stamped', bodyState: body('x') });
      const before = repo.stampOf(docId);
      repo.setDates(docId, { createdAt: MADE, updatedAt: EDITED });
      const after = repo.stampOf(docId);
      return { before, after, updatedAt: repo.get(docId)?.updatedAt };
    });
    expect(stamps.after!.wallMs).toBeGreaterThan(stamps.before!.wallMs);
    expect(stamps.updatedAt).toBe(EDITED);
  });

  it('answers false for an entry that is not there, and for a purged one', async () => {
    const outcome = await withRepo(3, (repo) => {
      const missing = repo.setDates(new Uint8Array(16).fill(0xee), { createdAt: MADE });
      const docId = repo.create({ title: 'destroyed', bodyState: body('x') });
      repo.softDelete(docId);
      repo.purge(docId);
      return { missing, purged: repo.setDates(docId, { createdAt: MADE }) };
    });
    expect(outcome.missing).toBe(false);
    expect(outcome.purged).toBe(false);
  });
});

describe.skipIf(!addonBuilt)('listing without a page', () => {
  it('answers with every live entry when no limit is given', async () => {
    const counts = await withRepo(4, (repo) => {
      for (let n = 0; n < 60; n += 1) {
        repo.create({ title: `entry ${n}`, bodyState: body('x'), tags: n % 3 === 0 ? ['a'] : [] });
      }
      return { all: repo.list({}).length, page: repo.list({ limit: 10 }).length };
    });
    expect(counts.all).toBeGreaterThanOrEqual(60);
    expect(counts.page).toBe(10);
  });

  it('carries each entry’s tags, however many rows come back', async () => {
    const rows = await withRepo(5, (repo) => {
      repo.create({ title: 'tagged one', bodyState: body('x'), tags: ['travel'] });
      repo.create({ title: 'untagged', bodyState: body('y') });
      repo.create({ title: 'tagged two', bodyState: body('z'), tags: ['weather', 'travel'] });
      return repo.list({}).map((e) => ({ title: e.title, tags: [...e.tags].sort() }));
    });
    const of = (title: string) => rows.find((r) => r.title === title)?.tags;
    expect(of('tagged one')).toEqual(['travel']);
    expect(of('untagged')).toEqual([]);
    expect(of('tagged two')).toEqual(['travel', 'weather']);
  });

  it('keeps the trash and the journal apart when neither is paged', async () => {
    const seen = await withRepo(6, (repo) => {
      const kept = repo.create({ title: 'still here', bodyState: body('x') });
      const gone = repo.create({ title: 'thrown away', bodyState: body('y') });
      repo.softDelete(gone);
      return {
        live: repo.list({}).map((e) => e.title),
        trash: repo.list({ deleted: true }).map((e) => e.title),
        kept,
      };
    });
    expect(seen.live).toContain('still here');
    expect(seen.live).not.toContain('thrown away');
    expect(seen.trash).toContain('thrown away');
    expect(seen.trash).not.toContain('still here');
  });
});
