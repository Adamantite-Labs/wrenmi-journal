import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BLOB_CHUNK_BYTES, CHUNK_BYTES, deriveFromMasterKey, openRecord, sealChunk, splitChunks } from '@wrenmi/core';
import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';

import { BlobRepository, storedBytesOf } from './blobs.js';
import { ensureVaultId } from './vault-meta.js';
import { migrate } from './migrations.js';
import { isPlaintextIndexTable } from './schema.js';
import type { SqlDriver } from './driver.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
const MASTER_KEY = new Uint8Array(32).fill(0x4d);

let workspace = '';
const containers: { path: string; geometry: ContainerGeometry; release: () => void }[] = [];

async function containersPlaceFor(index: number): Promise<{ path: string; slot: ContainerGeometry['slots'][number] }> {
  const { createContainer, acquireContainerLock } = await import('@wrenmi/container');
  const make = (): void => {
    const path = join(workspace, `container-${String(containers.length)}`);
    const created = createContainer(randomBytes, { regionBytes: 4 * 1024 * 1024 });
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

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function png(size: number, seed = 3): Uint8Array {
  const out = new Uint8Array(size);
  let x = seed;
  for (let i = 0; i < size; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x & 0xff;
  }
  return out;
}

async function withBlobs<T>(slot: number, body: (repo: BlobRepository, db: SqlDriver) => T): Promise<T> {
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
      const repo = new BlobRepository({
        db,
        blobKey: deriveFromMasterKey(MASTER_KEY, 'blob'),
        vaultId: ensureVaultId(db, randomBytes),
        randomBytes,
        nowMs: () => 1_756_000_000_000,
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
  workspace = mkdtempSync(join(scratch, 'blobs-'));
  header = newSlotHeader(randomBytes, MASTER_KEY, Date.now());
});

afterAll(() => {
  for (const container of containers) container.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('BlobRepository', () => {
  it('lists media types for a search, skipping one that will not open rather than failing', async () => {
    const got = await withBlobs(8, (repo, db) => {
      const kept = repo.put(png(600), 'image/png');
      const damaged = repo.put(png(700), 'image/jpeg');
      db.run('UPDATE blobs SET media_type_enc = ? WHERE blob_id = ?', [new Uint8Array(60).fill(7), damaged.blobId]);
      return { listed: repo.mediaTypes().map((m) => [Buffer.from(m.blobId).toString('hex'), m.mediaType]), kept };
    });
    expect(got.listed).toEqual([[Buffer.from(got.kept.blobId).toString('hex'), 'image/png']]);
  });

  it('measures what a scrub would still find, and records it for a file stored before that was measured', async () => {
    const got = await withBlobs(9, (repo, db) => {
      const other = repo.put(png(800), 'application/pdf');
      const sig = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const ihdr = Uint8Array.from([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0xde, 0xad, 0xbe, 0xef]);
      const iend = Uint8Array.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
      const bare = new Uint8Array([...sig, ...ihdr, ...iend]);
      const clean = repo.put(bare, 'image/png');
      const atPut = [repo.metadataOf(other.blobId), repo.metadataOf(clean.blobId)];
      db.run('UPDATE blobs SET metadata_enc = NULL WHERE blob_id = ?', [clean.blobId]);
      const before = repo.metadataOf(clean.blobId);
      const listedBefore = repo.list().find((one) => hex(one.blobId) === hex(clean.blobId))?.metadata;
      const measured = repo.measureMetadata(clean.blobId, bare);
      return { atPut, before, listedBefore, measured, after: repo.metadataOf(clean.blobId) };
    });
    expect(got.atPut).toEqual(['unsupported', 'clean']);
    expect(got.before).toBeNull();
    expect(got.listedBefore).toBeNull();
    expect(got.measured).toBe('clean');
    expect(got.after).toBe('clean');
  });

  it('keeps a name per file, renamed and taken away, given once to a file that has none', async () => {
    const got = await withBlobs(10, (repo) => {
      const named = repo.put(png(900, 11), 'application/pdf', 'as-supplied', '  Receipt\u0007 March.pdf ');
      const unnamed = repo.put(png(900, 12), 'application/pdf');
      const asPut = [repo.nameOf(named.blobId), repo.nameOf(unnamed.blobId)];
      repo.put(png(900, 11), 'application/pdf', 'as-supplied', 'Something else');
      repo.put(png(900, 12), 'application/pdf', 'as-supplied', 'Ticket');
      const afterDedup = [repo.nameOf(named.blobId), repo.nameOf(unnamed.blobId)];
      repo.rename(named.blobId, 'x'.repeat(400));
      const long = repo.nameOf(named.blobId)?.length;
      repo.rename(named.blobId, '   ');
      const cleared = repo.nameOf(named.blobId);
      const listed = repo.list().find((one) => hex(one.blobId) === hex(unnamed.blobId))?.name;
      const missing = repo.rename(new Uint8Array(16), 'nobody');
      return { asPut, afterDedup, long, cleared, listed, missing };
    });
    expect(got.asPut).toEqual(['Receipt March.pdf', null]);
    expect(got.afterDedup).toEqual(['Receipt March.pdf', 'Ticket']);
    expect(got.long).toBe(255);
    expect(got.cleared).toBeNull();
    expect(got.listed).toBe('Ticket');
    expect(got.missing).toBe(false);
  });

  it('round-trips a multi-chunk file with its media type', async () => {
    const file = png(CHUNK_BYTES * 2 + 501);
    const got = await withBlobs(0, (repo) => {
      const stored = repo.put(file, 'image/png');
      return { stored, read: repo.get(stored.blobId) };
    });
    expect(got.stored.byteLength).toBe(file.length);
    expect(got.read?.bytes).toEqual(file);
    expect(got.read?.mediaType).toBe('image/png');
  });

  it('stores an identical file once (deduplication)', async () => {
    const file = png(20_000, 8);
    const counts = await withBlobs(1, (repo, db) => {
      const a = repo.put(file, 'image/png');
      const rows1 = Number(db.query('SELECT count(*) FROM blob_chunks')[0]?.[0]);
      const b = repo.put(file, 'image/png');
      const rows2 = Number(db.query('SELECT count(*) FROM blob_chunks')[0]?.[0]);
      return { same: Buffer.from(a.blobId).equals(Buffer.from(b.blobId)), rows1, rows2 };
    });
    expect(counts.same).toBe(true);
    expect(counts.rows2).toBe(counts.rows1);
  });

  it('keeps different files apart', async () => {
    const outcome = await withBlobs(2, (repo) => {
      const a = repo.put(png(3000, 1), 'image/png');
      const b = repo.put(png(3000, 2), 'image/jpeg');
      return {
        distinct: !Buffer.from(a.blobId).equals(Buffer.from(b.blobId)),
        aType: repo.describe(a.blobId)?.mediaType,
        bType: repo.describe(b.blobId)?.mediaType,
      };
    });
    expect(outcome.distinct).toBe(true);
    expect(outcome.aType).toBe('image/png');
    expect(outcome.bType).toBe('image/jpeg');
  });

  it('returns null for a blob that is not there, and for a malformed id', async () => {
    const outcome = await withBlobs(3, (repo) => ({
      missing: repo.get(randomBytes(16)),
      malformed: repo.get(randomBytes(4)),
    }));
    expect(outcome.missing).toBeNull();
    expect(outcome.malformed).toBeNull();
  });

  it('links blobs to entries, and counts references', async () => {
    const outcome = await withBlobs(4, (repo) => {
      const stored = repo.put(png(1000), 'image/png');
      const one = randomBytes(16);
      const two = randomBytes(16);
      repo.link(one, stored.blobId);
      repo.link(two, stored.blobId);
      repo.link(two, stored.blobId);
      return {
        refs: repo.referenceCount(stored.blobId),
        linked: repo.linkedTo(two).length,
      };
    });
    expect(outcome.refs).toBe(2);
    expect(outcome.linked).toBe(1);
  });

  it('removes the files an entry held once its links are gone, keeping the ones another entry still holds', async () => {
    const outcome = await withBlobs(3, (repo, db) => {
      const shared = repo.put(png(2000), 'image/png');
      const only = repo.put(png(3000), 'image/png');
      const purged = randomBytes(16);
      const other = randomBytes(16);
      repo.link(purged, shared.blobId);
      repo.link(other, shared.blobId);
      repo.link(purged, only.blobId);

      const held = repo.linkedTo(purged);
      db.run('DELETE FROM entry_blobs WHERE doc_id = ?', [purged]);
      const deleted = repo.removeMany(held).deleted.length;
      return {
        deleted,
        links: repo.linkedTo(purged).length,
        sharedStillThere: repo.get(shared.blobId) !== null,
        onlyGone: repo.get(only.blobId) === null,
        chunks: db.query('SELECT count(*) FROM blob_chunks WHERE blob_id = ?', [
          only.blobId,
        ])[0]?.[0],
        otherStillLinked: repo.referenceCount(shared.blobId),
      };
    });

    expect(outcome.deleted).toBe(1);
    expect(outcome.links).toBe(0);
    expect(outcome.sharedStillThere).toBe(true);
    expect(outcome.onlyGone).toBe(true);
    expect(outcome.chunks).toBe(0);
    expect(outcome.otherStillLinked).toBe(1);
  });

  it('leaves an unreferenced file alone, because an upload precedes its entry', async () => {
    const outcome = await withBlobs(3, (repo) => {
      const orphan = repo.put(png(1500), 'image/png');
      repo.removeMany(repo.linkedTo(randomBytes(16)));
      return repo.get(orphan.blobId) !== null;
    });
    expect(outcome).toBe(true);
  });

  it('writes no attachment plaintext into any cell', async () => {
    const marker = new TextEncoder().encode('ATTACHMENT-CANARY-6b2f9d41-'.repeat(40));
    const found = await withBlobs(5, (repo, db) => {
      repo.put(marker, 'application/octet-stream');
      const tables = db
        .query("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .map((r) => String(r[0]))
        .filter((name) => !isPlaintextIndexTable(name));
      const hay: number[] = [];
      for (const table of tables) {
        for (const row of db.query(`SELECT * FROM "${table}"`)) {
          for (const cell of row) {
            if (cell instanceof Uint8Array) hay.push(...cell);
            else if (cell !== null) hay.push(...new TextEncoder().encode(String(cell)));
          }
        }
      }
      return Buffer.from(hay).includes(Buffer.from(marker.subarray(0, 27)));
    });
    expect(found).toBe(false);
  });

  it('refuses a file whose chunks were tampered with in the database', async () => {
    const outcome = await withBlobs(6, (repo, db) => {
      const stored = repo.put(png(CHUNK_BYTES + 100), 'image/png');
      const chunk = db.query('SELECT data FROM blob_chunks WHERE blob_id = ? AND idx = 0', [
        stored.blobId,
      ])[0]?.[0] as Uint8Array;
      const altered = new Uint8Array(chunk);
      altered[50] = (altered[50] ?? 0) ^ 0xff;
      db.run('UPDATE blob_chunks SET data = ? WHERE blob_id = ? AND idx = 0', [
        altered,
        stored.blobId,
      ]);
      try {
        repo.get(stored.blobId);
        return 'opened';
      } catch {
        return 'refused';
      }
    });
    expect(outcome).toBe('refused');
  });

  it('refuses a file whose last chunk was deleted', async () => {
    const outcome = await withBlobs(7, (repo, db) => {
      const stored = repo.put(png(CHUNK_BYTES * 3), 'image/png');
      db.run('DELETE FROM blob_chunks WHERE blob_id = ? AND idx = 2', [stored.blobId]);
      try {
        repo.get(stored.blobId);
        return 'opened';
      } catch {
        return 'refused';
      }
    });
    expect(outcome).toBe('refused');
  });
});

describe('the storage screen s list, and bulk removal', () => {
  it('lists this vault s attachments largest first, with what each one is', async () => {
    await withBlobs(4, (repo) => {
      const small = repo.put(png(2_000, 11), 'image/png', 'balanced');
      const large = repo.put(png(9_000, 12), 'image/jpeg', 'as-supplied');
      const middle = repo.put(png(5_000, 13), 'image/png');

      const mine = new Set([small, large, middle].map((a) => hex(a.blobId)));
      const listed = repo.list().filter((a) => mine.has(hex(a.blobId)));
      expect(listed).toHaveLength(3);

      expect(listed.map((a) => a.byteLength)).toEqual([9_000, 5_000, 2_000]);
      expect(hex(listed[0]!.blobId)).toBe(hex(large.blobId));
      expect(hex(listed[2]!.blobId)).toBe(hex(small.blobId));

      expect(listed[0]!.mediaType).toBe('image/jpeg');

      expect(listed[0]!.storedAs).toBe('as-supplied');
      expect(listed[2]!.storedAs).toBe('balanced');
      expect(listed.find((a) => hex(a.blobId) === hex(middle.blobId))!.storedAs).toBeNull();

      expect(listed.every((a) => a.references === 0)).toBe(true);
    });
  });

  it('refuses to remove a file an entry still shows, and says which', async () => {
    await withBlobs(5, (repo) => {
      const shared = repo.put(png(3_000, 21), 'image/png', 'high');
      const loose = repo.put(png(4_000, 22), 'image/png', 'high');
      const docId = new Uint8Array(16).fill(7);
      repo.link(docId, shared.blobId);

      const result = repo.removeMany([shared.blobId, loose.blobId]);

      expect(result.deleted.map(hex)).toEqual([hex(loose.blobId)]);
      expect(result.stillReferenced.map(hex)).toEqual([hex(shared.blobId)]);
      expect(result.freedBytes).toBe(4_000);

      expect(repo.get(shared.blobId)).not.toBeNull();
      expect(repo.get(loose.blobId)).toBeNull();
    });
  });

  it('is resumable: what it removed is gone and the rest is untouched', async () => {
    await withBlobs(6, (repo) => {
      const one = repo.put(png(1_500, 31), 'image/png', 'high');
      const two = repo.put(png(1_600, 32), 'image/png', 'high');
      const three = repo.put(png(1_700, 33), 'image/png', 'high');

      repo.removeMany([one.blobId]);

      expect(repo.get(one.blobId)).toBeNull();
      expect(repo.get(two.blobId)).not.toBeNull();
      expect(repo.get(three.blobId)).not.toBeNull();

      const rest = repo.removeMany([one.blobId, two.blobId, three.blobId]);
      expect(rest.deleted).toHaveLength(2);
      const remaining = repo
        .list()
        .filter((a) => [one, two, three].some((b) => hex(b.blobId) === hex(a.blobId)));
      expect(remaining).toHaveLength(0);
    });
  });

  it('leaves no chunk behind when a file is removed', async () => {
    await withBlobs(7, (repo, db) => {
      const big = repo.put(png(200_000, 41), 'image/png', 'maximum');
      expect(db.query('SELECT COUNT(*) FROM blob_chunks WHERE blob_id = ?', [big.blobId])[0]![0])
        .toBeGreaterThan(1);

      repo.removeMany([big.blobId]);

      expect(db.query('SELECT COUNT(*) FROM blob_chunks WHERE blob_id = ?', [big.blobId])[0]![0]).toBe(0);
      expect(db.query('SELECT COUNT(*) FROM blobs WHERE blob_id = ?', [big.blobId])[0]![0]).toBe(0);
    });
  });
});

describe('what a file takes in the database', () => {
  it('is its sealed chunks over the pages, 48 bytes of each kept by the encryption', () => {
    const page = 4096;
    expect(storedBytesOf(CHUNK_BYTES, CHUNK_BYTES, page) / page).toBeCloseTo(17.12, 1);
    expect(storedBytesOf(BLOB_CHUNK_BYTES, BLOB_CHUNK_BYTES, page) / page).toBeCloseTo(15.12, 1);
    const big = 4 * 1024 * 1024;
    const saved = 1 - storedBytesOf(big, BLOB_CHUNK_BYTES, page) / storedBytesOf(big, CHUNK_BYTES, page);
    expect(saved).toBeGreaterThan(0.05);
    expect(storedBytesOf(1000, BLOB_CHUNK_BYTES, page)).toBeLessThan(page);
  });
});

describe.skipIf(!addonBuilt)('storing files more compactly', () => {
  it('cuts a new file to fill its pages, and seals an old one again unchanged, in less room', async () => {
    await withBlobs(11, (repo, db) => {
      const file = png(CHUNK_BYTES * 5 + 321, 77);
      const stored = repo.put(file, 'application/pdf', 'as-supplied', 'Old.pdf');
      repo.setDetails(stored.blobId, { description: 'kept', tags: ['old'] });
      const firstLength = () =>
        Number(db.query('SELECT length(data) FROM blob_chunks WHERE blob_id = ? AND idx = 0', [stored.blobId])[0]?.[0]);
      expect(firstLength()).toBe(BLOB_CHUNK_BYTES + 40);
      expect(repo.repack(10)).toEqual({ repacked: 0, remaining: 0, failed: 0 });

      const key = openRecord(deriveFromMasterKey(MASTER_KEY, 'blob'), { vaultId: ensureVaultId(db, randomBytes), docId: stored.blobId },
        db.query('SELECT wrapped_key FROM blobs WHERE blob_id = ?', [stored.blobId])[0]![0] as Uint8Array);
      const old = splitChunks(file, CHUNK_BYTES).map((part, i, all) => sealChunk(key, stored.blobId, i, all.length, part, randomBytes));
      db.run('DELETE FROM blob_chunks WHERE blob_id = ?', [stored.blobId]);
      old.forEach((chunk, i) => db.run('INSERT INTO blob_chunks (blob_id, idx, data) VALUES (?, ?, ?)', [stored.blobId, i, chunk]));
      db.run('UPDATE blobs SET chunk_count = ? WHERE blob_id = ?', [old.length, stored.blobId]);
      expect(repo.get(stored.blobId)?.bytes).toEqual(file);
      const listed = repo.list().find((a) => hex(a.blobId) === hex(stored.blobId))!;
      expect(listed.repackSavesBytes).toBeGreaterThan(0);

      const pages = () => Number(db.query('PRAGMA page_count')[0]?.[0]) - Number(db.query('PRAGMA freelist_count')[0]?.[0]);
      const before = pages();
      expect(repo.repack(10)).toEqual({ repacked: 1, remaining: 0, failed: 0 });
      expect(repo.get(stored.blobId)?.bytes).toEqual(file);
      expect(repo.nameOf(stored.blobId)).toBe('Old.pdf');
      expect(repo.detailsOf(stored.blobId).tags).toEqual(['old']);
      expect(firstLength()).toBe(BLOB_CHUNK_BYTES + 40);
      expect(pages()).toBeLessThan(before);
      expect(repo.list().find((a) => hex(a.blobId) === hex(stored.blobId))!.repackSavesBytes).toBe(0);
    });
  });
});

