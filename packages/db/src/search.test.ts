import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HybridLogicalClock, documentWithText, encodeState } from '@wrenmi/core';
import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';

import { EntryRepository, MATCH_CLOSE, MATCH_OPEN, ftsQuery } from './entries.js';
import { ensureVaultId } from './vault-meta.js';
import { migrate } from './migrations.js';
import { isPlaintextIndexTable } from './schema.js';
import type { SqlDriver } from './driver.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const body = (text: string): Uint8Array => encodeState(documentWithText(text));

const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
const MASTER_KEY = new Uint8Array(32).fill(0x77);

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

async function withRepo<T>(slot: number, body: (repo: EntryRepository, db: SqlDriver) => T): Promise<T> {
  const { withMountedSlot } = await import('@wrenmi/container');
  const place = await containersPlaceFor(slot);
  const { result, sizes } = await withMountedSlot(
    {
      path: place.path,
      slot: place.slot,
      header,
      sizes: sizesBySlot.get(slot) ?? { dbSize: 0, walSize: 0, journalSize: 0 },
    },
    (mounted) => {
      const db = mounted as unknown as SqlDriver;
      migrate(db);
      const repo = new EntryRepository({
        db,
        masterKey: MASTER_KEY,
        vaultId: ensureVaultId(db, randomBytes),
        clock: new HybridLogicalClock(new Uint8Array(16).fill(2), () => Date.now()),
        randomBytes,
        nowMs: () => Date.now(),
      });
      return body(repo, db);
    },
  );
  sizesBySlot.set(slot, sizes);
  return result as T;
}

beforeAll(async () => {
  if (!addonBuilt) return;
  const { newSlotHeader } = await import('@wrenmi/container');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'search-'));
  header = newSlotHeader(randomBytes, MASTER_KEY, Date.now());
});

afterAll(() => {
  for (const container of containers) container.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe('ftsQuery', () => {
  it('quotes every term, so any typing is a search rather than a syntax error', () => {
    expect(ftsQuery('mountains')).toBe('"mountains"');
    expect(ftsQuery('rained hill')).toBe('"rained" "hill"');
    expect(ftsQuery('foo AND')).toBe('"foo" "AND"');
    expect(ftsQuery('a "b c')).toBe('"a" "b c"');
  });

  it('keeps a trailing star as a prefix match', () => {
    expect(ftsQuery('rain*')).toBe('"rain"*');
    expect(ftsQuery('"the poo"*')).toBe('"the poo"*');
  });

  it('keeps words in quotes together as one phrase', () => {
    expect(ftsQuery('"the pool" cold')).toBe('"the pool" "cold"');
    expect(ftsQuery('say "hi""')).toBe('"say" "hi"');
    expect(ftsQuery('""')).toBe('');
  });

  it('is empty for input with nothing in it', () => {
    expect(ftsQuery('   ')).toBe('');
    expect(ftsQuery('*')).toBe('');
  });
});

describe.skipIf(!addonBuilt)('search', () => {
  it('finds an entry by a word in its body, and ranks it', async () => {
    const hits = await withRepo(0, (repo) => {
      repo.create({
        title: 'Walk up the hill',
        bodyState: body('It rained the whole way up. Worth it for ten minutes at the top.'),
        tags: ['personal'],
      });
      repo.create({ title: 'Groceries', bodyState: body('bread, milk, coffee'), tags: [] });
      return repo.search('rained');
    });

    expect(hits).toHaveLength(1);
    expect(hits[0]!.title).toBe('Walk up the hill');
    expect(typeof hits[0]!.score).toBe('number');
  });

  it('returns a snippet with the match marked', async () => {
    const hits = await withRepo(0, (repo) => repo.search('rained'));
    expect(hits[0]!.snippet).toContain(`${MATCH_OPEN}rained${MATCH_CLOSE}`);
  });

  it('matches a prefix', async () => {
    const hits = await withRepo(0, (repo) => repo.search('rain*'));
    expect(hits.map((h) => h.title)).toContain('Walk up the hill');
  });

  it('matches the title as well as the body', async () => {
    const hits = await withRepo(0, (repo) => repo.search('Groceries'));
    expect(hits.map((h) => h.title)).toEqual(['Groceries']);
  });

  it('ignores diacritics, because a journal is written by a human', async () => {
    const hits = await withRepo(1, (repo) => {
      repo.create({ title: 'Cafe visit', bodyState: body('Sat in the café all afternoon'), tags: [] });
      return repo.search('cafe');
    });
    expect(hits).toHaveLength(1);
  });

  it('takes a query that would be a syntax error unquoted', async () => {
    const hits = await withRepo(0, (repo) => repo.search('AND OR NEAR('));
    expect(Array.isArray(hits)).toBe(true);
  });

  it('returns nothing for an empty query rather than everything', async () => {
    expect(await withRepo(0, (repo) => repo.search('   '))).toEqual([]);
  });

  it('follows an edit', async () => {
    const outcome = await withRepo(2, (repo) => {
      const docId = repo.create({ title: 'Draft', bodyState: body('aardvark'), tags: [] });
      const before = repo.search('aardvark').length;
      repo.update(docId, { bodyState: body('buffalo') });
      return { before, gone: repo.search('aardvark').length, now: repo.search('buffalo').length };
    });
    expect(outcome.before).toBe(1);
    expect(outcome.gone).toBe(0);
    expect(outcome.now).toBe(1);
  });

  it('reindexes from the row, not the patch', async () => {
    const outcome = await withRepo(3, (repo) => {
      const docId = repo.create({ title: 'Original', bodyState: body('pomegranate'), tags: [] });
      repo.update(docId, { title: 'Renamed' });
      return { body: repo.search('pomegranate').length, title: repo.search('Renamed').length };
    });
    expect(outcome.body).toBe(1);
    expect(outcome.title).toBe(1);
  });

  it('drops a trashed entry out of search, and brings it back on restore', async () => {
    const outcome = await withRepo(4, (repo) => {
      const docId = repo.create({ title: 'Temporary', bodyState: body('zeppelin'), tags: [] });
      const before = repo.search('zeppelin').length;
      repo.softDelete(docId);
      const trashed = repo.search('zeppelin').length;
      repo.restore(docId);
      return { before, trashed, restored: repo.search('zeppelin').length };
    });
    expect(outcome).toEqual({ before: 1, trashed: 0, restored: 1 });
  });

  it('rebuilds an index that arrived empty', async () => {
    const outcome = await withRepo(5, (repo, db) => {
      repo.create({ title: 'One', bodyState: body('narwhal'), tags: [] });
      repo.create({ title: 'Two', bodyState: body('narwhal again'), tags: [] });
      db.exec('DELETE FROM entries_fts');
      const broken = repo.search('narwhal').length;
      const rebuilt = repo.reindexIfEmpty();
      return { broken, rebuilt, after: repo.search('narwhal').length };
    });
    expect(outcome.broken).toBe(0);
    expect(outcome.rebuilt).toBe(2);
    expect(outcome.after).toBe(2);
  });

  it('does nothing when the index is already populated', async () => {
    expect(await withRepo(5, (repo) => repo.reindexIfEmpty())).toBe(0);
  });
});

describe.skipIf(!addonBuilt)('searching with filters, a page at a time', () => {
  const DAY = 86_400_000;
  const start = Date.UTC(2026, 9, 1);
  const home = new Uint8Array(16).fill(0xa1);
  const work = new Uint8Array(16).fill(0xb2);
  type Made = { pool: Uint8Array; call: Uint8Array; run: Uint8Array; list: Uint8Array };

  const seed = (repo: EntryRepository, db: SqlDriver): Made => {
    const pool = repo.create({ title: 'The pool', bodyState: body('Cold water, then warm.'), tags: ['outside', 'health'], notebookId: home });
    const call = repo.create({ title: 'A long call', bodyState: body('We talked about a villa with a pool.'), tags: ['thinking'], notebookId: home });
    const run = repo.create({ title: 'Steady progress', bodyState: body('A run, breakfast, and a swim in the pool.'), tags: ['health'], notebookId: work });
    const list = repo.create({ title: 'Shopping', bodyState: body('Bread and milk.'), tags: [], notebookId: work });
    repo.setDates(pool, { createdAt: start, updatedAt: start + 4 * DAY });
    repo.setDates(call, { createdAt: start + DAY, updatedAt: start + DAY });
    repo.setDates(run, { createdAt: start + 2 * DAY, updatedAt: start + 2 * DAY });
    repo.setDates(list, { createdAt: start + 3 * DAY, updatedAt: start + 3 * DAY });
    db.run('INSERT INTO entry_blobs (doc_id, blob_id) VALUES (?, ?)', [run, new Uint8Array(32).fill(9)]);
    return { pool, call, run, list };
  };
  const titles = (found: { hits: readonly { title: string }[] }) => found.hits.map((hit) => hit.title);

  it('puts the entry named for the word before the ones that only mention it', async () => {
    const found = await withRepo(6, (repo, db) => {
      seed(repo, db);
      return repo.find({ q: 'pool' });
    });
    expect(found.total).toBe(3);
    expect(titles(found)[0]).toBe('The pool');
  });

  it('narrows by notebook, by every tag asked for, and by the attachments asked for', async () => {
    const [inWork, healthOutside, pictured, other, none] = await withRepo(6, (repo) => [
      repo.find({ q: 'pool', notebooks: [work] }),
      repo.find({ tags: ['health', 'outside'] }),
      repo.find({ blobs: [new Uint8Array(32).fill(1), new Uint8Array(32).fill(9)] }),
      repo.find({ blobs: [new Uint8Array(32).fill(1)] }),
      repo.find({ q: 'pool', blobs: [] }),
    ]);
    expect(titles(inWork)).toEqual(['Steady progress']);
    expect(titles(healthOutside)).toEqual(['The pool']);
    expect(titles(pictured)).toEqual(['Steady progress']);
    expect(other.total).toBe(0);
    expect(none.total).toBe(0);
  });

  it('takes a date range over the created date by default, or the edited one when asked', async () => {
    const [created, edited] = await withRepo(6, (repo) => [
      repo.find({ from: start + 3 * DAY, to: start + 5 * DAY }),
      repo.find({ from: start + 3 * DAY, to: start + 5 * DAY, dateField: 'updated' }),
    ]);
    expect(titles(created)).toEqual(['Shopping']);
    expect(titles(edited)).toEqual(['The pool', 'Shopping']);
  });

  it('lists filters alone newest first, with the start of each entry as its line', async () => {
    const found = await withRepo(6, (repo) => repo.find({ notebooks: [home, work] }));
    expect(titles(found)).toEqual(['Shopping', 'Steady progress', 'A long call', 'The pool']);
    expect(found.hits[0]!.snippet).toBe('Bread and milk.');
  });

  it('pages: the total is every match, and each page carries on from the last', async () => {
    const [first, second] = await withRepo(6, (repo) => [
      repo.find({ notebooks: [home, work], limit: 3 }),
      repo.find({ notebooks: [home, work], limit: 3, offset: 3 }),
    ]);
    expect(first.total).toBe(4);
    expect(second.total).toBe(4);
    expect([...titles(first), ...titles(second)]).toEqual(['Shopping', 'Steady progress', 'A long call', 'The pool']);
  });

  it('finds words in quotes only together and in order', async () => {
    const [phrase, apart] = await withRepo(6, (repo) => [
      repo.find({ q: '"swim in the pool"' }),
      repo.find({ q: '"pool swim"' }),
    ]);
    expect(titles(phrase)).toEqual(['Steady progress']);
    expect(phrase.total).toBe(1);
    expect(apart.total).toBe(0);
  });
});

describe('the canary exemption is narrow', () => {
  it('covers the index and its shadow tables', () => {
    for (const name of [
      'entries_fts',
      'entries_fts_data',
      'entries_fts_content',
      'entries_fts_docsize',
      'entries_fts_idx',
      'entries_fts_config',
    ]) {
      expect(isPlaintextIndexTable(name), name).toBe(true);
    }
  });

  it('covers nothing else', () => {
    for (const name of ['entries', 'entry_tags', 'meta', 'entries_ftsx', 'fts_entries']) {
      expect(isPlaintextIndexTable(name), name).toBe(false);
    }
  });
});
