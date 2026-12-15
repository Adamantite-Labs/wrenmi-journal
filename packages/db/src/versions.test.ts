import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HybridLogicalClock, documentFrom, documentWithText, encodeState, textOf, utf8, withFieldValues, withIcon } from '@wrenmi/core';
import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';

import { EntryRepository, KEEP_VERSIONS, KEEP_VERSIONS_FOR_MS } from './entries.js';
import { ensureVaultId } from './vault-meta.js';
import { migrate } from './migrations.js';
import { writeWriting } from './settings.js';
import type { SqlDriver } from './driver.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'));

const body = (text: string): Uint8Array => encodeState(documentWithText(text));
const words = (state: Uint8Array | undefined): string => textOf(documentFrom(state ?? new Uint8Array(0)));
const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
const MASTER_KEY = new Uint8Array(32).fill(0x6b);
const DAY = 24 * 60 * 60 * 1000;

let workspace = '';
let header: SlotHeader;
const containers: { path: string; geometry: ContainerGeometry; release: () => void }[] = [];
const sizesBySlot = new Map<number, SlotSizes>();

async function placeFor(index: number): Promise<{ path: string; slot: ContainerGeometry['slots'][number] }> {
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

beforeAll(async () => {
  if (!addonBuilt) return;
  const { newSlotHeader } = await import('@wrenmi/container');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'versions-'));
  header = newSlotHeader(randomBytes, MASTER_KEY, Date.now());
});

afterAll(() => {
  for (const container of containers) container.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

interface Clock {
  now: number;
}

async function withRepo<T>(slotIndex: number, run: (repo: EntryRepository, db: SqlDriver, clock: Clock) => T): Promise<T> {
  const { withMountedSlot } = await import('@wrenmi/container');
  const place = await placeFor(slotIndex);
  const { result, sizes } = await withMountedSlot(
    { path: place.path, slot: place.slot, header, sizes: sizesBySlot.get(slotIndex) ?? { dbSize: 0, walSize: 0, journalSize: 0 } },
    (slot) => {
      const db = slot as unknown as SqlDriver;
      migrate(db);
      const vaultId = ensureVaultId(db, randomBytes);
      const clock: Clock = { now: 1_756_000_000_000 };
      const repo = new EntryRepository({
        db,
        masterKey: MASTER_KEY,
        vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(4), () => clock.now),
        randomBytes,
        nowMs: () => clock.now,
      });
      return run(repo, db, clock);
    },
  );
  sizesBySlot.set(slotIndex, sizes);
  return result as T;
}

describe.skipIf(!addonBuilt)('earlier versions of an entry', () => {
  it('keeps the text as it stood before a writing session, and only when asked', async () => {
    const outcome = await withRepo(0, (repo) => {
      const docId = repo.create({ title: 'Monday', bodyState: body('first draft') });
      repo.update(docId, { bodyState: body('first draft, longer') });
      const afterTyping = repo.versions(docId).length;
      repo.update(docId, { bodyState: body('second session') }, { keepVersion: 'session' });
      const versions = repo.versions(docId);
      return { afterTyping, versions, kept: repo.version(docId, versions[0]!.versionId) };
    });
    expect(outcome.afterTyping).toBe(0);
    expect(outcome.versions).toHaveLength(1);
    expect(outcome.versions[0]!.reason).toBe('session');
    expect(outcome.kept?.title).toBe('Monday');
    expect(words(outcome.kept?.bodyState)).toBe('first draft, longer');
  });

  it('keeps nothing when nothing would be replaced', async () => {
    const outcome = await withRepo(1, (repo) => {
      const fresh = repo.create({ title: 'Untitled', bodyState: body('') });
      repo.update(fresh, { title: 'Now named', bodyState: body('now written') }, { keepVersion: 'session' });
      const tagged = repo.create({ title: 'Tagged', bodyState: body('words') });
      repo.update(tagged, { tags: ['a'] }, { keepVersion: 'session' });
      const same = repo.get(tagged)!.bodyState;
      repo.update(tagged, { bodyState: same }, { keepVersion: 'session' });
      return { fresh: repo.versions(fresh).length, tagged: repo.versions(tagged).length };
    });
    expect(outcome).toEqual({ fresh: 0, tagged: 0 });
  });

  it('keeps a version for a field or an icon changed, and none for a body re-encoded with nothing visible changed', async () => {
    const DONE = 'd'.repeat(32);
    const outcome = await withRepo(9, (repo) => {
      const docId = repo.create({ title: 'Call the plumber', bodyState: body('before Friday') });
      repo.update(docId, { bodyState: body('before Friday') }, { keepVersion: 'session' });
      const reencoded = repo.versions(docId).length;
      repo.update(docId, { bodyState: withFieldValues(repo.get(docId)!.bodyState, { [DONE]: true })! }, { keepVersion: 'session' });
      const ticked = repo.versions(docId).length;
      repo.update(docId, { bodyState: withIcon(repo.get(docId)!.bodyState, 'emoji:🔧').state }, { keepVersion: 'session' });
      const iconed = repo.versions(docId).length;
      const [newest, older] = repo.versions(docId);
      const forgot = repo.forgetVersion(docId, newest!.versionId);
      const again = repo.forgetVersion(docId, newest!.versionId);
      return { reencoded, ticked, iconed, forgot, again, left: repo.versions(docId).map((v) => v.versionId), older: older!.versionId };
    });
    expect(outcome.reencoded).toBe(0);
    expect(outcome.ticked).toBe(1);
    expect(outcome.iconed).toBe(2);
    expect(outcome.forgot).toBe(true);
    expect(outcome.again).toBe(false);
    expect(outcome.left).toEqual([outcome.older]);
  });

  it('keeps no new versions when the vault is set not to', async () => {
    const kept = await withRepo(2, (repo, db) => {
      writeWriting(db, { keepVersions: false });
      const docId = repo.create({ title: 'Off', bodyState: body('one') });
      repo.update(docId, { bodyState: body('two') }, { keepVersion: 'session' });
      return repo.versions(docId).length;
    });
    expect(kept).toBe(0);
  });

  it('restores a version as a new edit, keeping the text it replaces', async () => {
    const outcome = await withRepo(3, (repo, db) => {
      const docId = repo.create({ title: 'Draft', bodyState: body('the original') });
      repo.update(docId, { title: 'Rewritten', bodyState: body('a rewrite') }, { keepVersion: 'session' });
      const original = repo.versions(docId)[0]!.versionId;
      writeWriting(db, { keepVersions: false });
      const restored = repo.restoreVersion(docId, original);
      const entry = repo.get(docId)!;
      const versions = repo.versions(docId);
      return {
        restored,
        title: entry.title,
        body: words(entry.bodyState),
        reasons: versions.map((v) => v.reason),
        replaced: words(repo.version(docId, versions[0]!.versionId)?.bodyState),
        searchable: repo.search('original').length,
      };
    });
    expect(outcome.restored).toBe(true);
    expect(outcome.title).toBe('Draft');
    expect(outcome.body).toBe('the original');
    expect(outcome.reasons).toEqual(['restore', 'session']);
    expect(outcome.replaced).toBe('a rewrite');
    expect(outcome.searchable).toBe(1);
  });

  it('keeps the newest twenty, and every version from the last thirty days', async () => {
    const outcome = await withRepo(4, (repo, _db, clock) => {
      const docId = repo.create({ title: 'Busy', bodyState: body('v0') });
      for (let i = 1; i <= 30; i += 1) {
        clock.now += DAY;
        repo.update(docId, { bodyState: body(`v${String(i)}`) }, { keepVersion: 'session' });
      }
      const spread = repo.versions(docId);
      for (let i = 31; i <= 60; i += 1) {
        clock.now += 60_000;
        repo.update(docId, { bodyState: body(`v${String(i)}`) }, { keepVersion: 'session' });
      }
      return { spread, burst: repo.versions(docId) };
    });
    expect(outcome.spread).toHaveLength(30);
    expect(outcome.spread[0]!.takenAt - outcome.spread.at(-1)!.takenAt).toBeLessThan(KEEP_VERSIONS_FOR_MS);
    expect(outcome.burst).toHaveLength(60);
  });

  it('prunes a version older than thirty days once twenty newer ones exist', async () => {
    const outcome = await withRepo(5, (repo, _db, clock) => {
      const docId = repo.create({ title: 'Old', bodyState: body('ancient') });
      repo.update(docId, { bodyState: body('v1') }, { keepVersion: 'session' });
      clock.now += 60 * DAY;
      for (let i = 2; i <= KEEP_VERSIONS + 1; i += 1) {
        clock.now += 1_000;
        repo.update(docId, { bodyState: body(`v${String(i)}`) }, { keepVersion: 'session' });
      }
      const versions = repo.versions(docId);
      return { count: versions.length, oldest: words(repo.version(docId, versions.at(-1)!.versionId)?.bodyState) };
    });
    expect(outcome.count).toBe(KEEP_VERSIONS);
    expect(outcome.oldest).not.toBe('ancient');
  });

  it('a permanent delete destroys every version of the entry', async () => {
    const canary = 'CANARY-VERSION-7c1e';
    const outcome = await withRepo(6, (repo, db) => {
      const docId = repo.create({ title: canary, bodyState: body(`${canary}-body`) });
      repo.update(docId, { title: 'later', bodyState: body('later') }, { keepVersion: 'session' });
      const before = repo.versions(docId).length;
      const sealed = db.query('SELECT title_enc, body_state_enc FROM entry_versions WHERE doc_id = ?', [docId])[0] as [Uint8Array, Uint8Array];
      repo.purge(docId);

      const tables = db
        .query("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .map((r) => String(r[0]));
      let found = 0;
      for (const table of tables) {
        for (const row of db.query(`SELECT * FROM "${table.replace(/"/g, '""')}"`)) {
          for (const cell of row) {
            if (!(cell instanceof Uint8Array)) continue;
            const haystack = Buffer.from(cell);
            if (sealed.some((needle) => haystack.includes(Buffer.from(needle)))) found += 1;
          }
        }
      }
      return {
        before,
        after: repo.versions(docId).length,
        rows: db.query('SELECT count(*) FROM entry_versions WHERE doc_id = ?', [docId])[0]?.[0],
        found,
      };
    });
    expect(outcome.before).toBe(1);
    expect(outcome.after).toBe(0);
    expect(outcome.rows).toBe(0);
    expect(outcome.found).toBe(0);
  });

  it('forgets one entry’s versions, or every entry’s, and counts what they weigh', async () => {
    const outcome = await withRepo(7, (repo) => {
      const a = repo.create({ title: 'A', bodyState: body('a1') });
      const b = repo.create({ title: 'B', bodyState: body('b1') });
      repo.update(a, { bodyState: body('a2') }, { keepVersion: 'session' });
      repo.update(b, { bodyState: body('b2') }, { keepVersion: 'session' });
      const weight = repo.versionUsage();
      const forgotA = repo.forgetVersions(a);
      const left = { a: repo.versions(a).length, b: repo.versions(b).length };
      const forgotAll = repo.forgetAllVersions();
      return { weight, forgotA, left, forgotAll, after: repo.versionUsage() };
    });
    expect(outcome.weight.count).toBe(2);
    expect(outcome.weight.byteLength).toBeGreaterThan(0);
    expect(outcome.forgotA).toBe(1);
    expect(outcome.left).toEqual({ a: 0, b: 1 });
    expect(outcome.forgotAll).toBe(1);
    expect(outcome.after).toEqual({ count: 0, byteLength: 0 });
  });

  it('seals a version: neither its title nor its body is in the clear', async () => {
    const canary = 'CANARY-SEALED-VERSION-91a';
    const cells = await withRepo(8, (repo, db) => {
      const docId = repo.create({ title: canary, bodyState: body(canary) });
      repo.update(docId, { title: 'x', bodyState: body('x') }, { keepVersion: 'session' });
      return db.query('SELECT * FROM entry_versions').flat();
    });
    const needle = utf8(canary);
    for (const cell of cells) {
      const bytes = cell instanceof Uint8Array ? cell : utf8(String(cell));
      expect(Buffer.from(bytes).includes(Buffer.from(needle))).toBe(false);
    }
  });
});
