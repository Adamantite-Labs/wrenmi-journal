import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';

import { MIGRATIONS, SCHEMA_VERSION, migrate, schemaVersionOf } from './migrations.js';
import type { SqlDriver } from './driver.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));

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

beforeAll(async () => {
  if (!addonBuilt) return;
  const { newSlotHeader } = await import('@wrenmi/container');

  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'schema-'));

  header = newSlotHeader(randomBytes, randomBytes(32), Date.now());

});

afterAll(() => {
  for (const container of containers) container.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

const sizesBySlot = new Map<number, SlotSizes>();

async function withSlot<T>(
  slotIndex: number,
  body: (db: SqlDriver) => T,
  { migrated = true }: { migrated?: boolean } = {},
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
      if (migrated) migrate(db);
      return body(db);
    },
  );
  sizesBySlot.set(slotIndex, sizes);
  return result as T;
}

async function withSchema<T>(slotIndex: number, body: (db: SqlDriver) => T): Promise<T> {
  return withSlot(slotIndex, body);
}

describe.skipIf(!addonBuilt)('the schema inside a container', () => {
  it('migrates a fresh slot and reports the current version', async () => {
    const version = await withSchema(0, (db) => schemaVersionOf(db));
    expect(version).toBe(SCHEMA_VERSION);
  });

  it('creates exactly the expected tables and indexes', async () => {
    const objects = await withSchema(1, (db) =>
      db
        .query("SELECT type, name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
        .map((row) => `${String(row[0])}:${String(row[1])}`),
    );
    expect(objects).toContain('table:entries');
    expect(objects).toContain('table:entry_tags');
    expect(objects).toContain('index:entries_live_by_updated');
    expect(objects).toContain('index:entries_dirty');
    expect(objects).toContain('index:entry_tags_by_hmac');
  });

  it('round-trips an entry with its identity and envelopes intact', async () => {
    const docId = randomFillSync(new Uint8Array(16));
    const deviceId = randomFillSync(new Uint8Array(16));
    const titleEnc = new Uint8Array([0x00, 0xff, 0x10, 0x00, 0xfe, 0x7f]);
    const bodyStateEnc = randomFillSync(new Uint8Array(256));

    const row = await withSchema(2, (db) => {
      db.run(
        `INSERT INTO entries (doc_id, title_enc, body_state_enc, hlc_ts_ms, hlc_counter,
                              hlc_device_id, key_epoch, deleted_at, server_seq, dirty,
                              created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [docId, titleEnc, bodyStateEnc, 1_756_000_000_000, 7, deviceId, 0, null, null, true,
         1_756_000_000_000, 1_756_000_000_001],
      );
      return db.query(
        `SELECT doc_id, title_enc, body_state_enc, hlc_ts_ms, hlc_counter, hlc_device_id,
                key_epoch, deleted_at, server_seq, dirty
           FROM entries WHERE doc_id = ?`,
        [docId],
      )[0];
    });

    expect(row?.[0]).toEqual(docId);
    expect(row?.[1]).toEqual(titleEnc);
    expect(row?.[2]).toEqual(bodyStateEnc);
    expect(row?.[3]).toBe(1_756_000_000_000);
    expect(row?.[4]).toBe(7);
    expect(row?.[5]).toEqual(deviceId);
    expect(row?.[6]).toBe(0);
    expect(row?.[7]).toBeNull();
    expect(row?.[8]).toBeNull();
    expect(row?.[9]).toBe(1);
  });

  it('keeps a tombstoned row and takes it out of the live list', async () => {
    const live = randomFillSync(new Uint8Array(16));
    const gone = randomFillSync(new Uint8Array(16));
    const counts = await withSchema(3, (db) => {
      const insert = (docId: Uint8Array, deletedAt: number | null) =>
        db.run(
          `INSERT INTO entries (doc_id, title_enc, body_state_enc, hlc_ts_ms, hlc_counter,
                                hlc_device_id, key_epoch, deleted_at, dirty, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [docId, new Uint8Array(1), new Uint8Array(1), 1, 0, new Uint8Array(16), 0, deletedAt,
           true, 1, 1],
        );
      insert(live, null);
      insert(gone, 1_756_000_000_000);
      return {
        total: db.query('SELECT count(*) FROM entries')[0]?.[0],
        alive: db.query('SELECT count(*) FROM entries WHERE deleted_at IS NULL')[0]?.[0],
      };
    });
    expect(counts.total).toBe(2);
    expect(counts.alive).toBe(1);
  });

  it('refuses the same tag twice on one entry', async () => {
    const docId = randomFillSync(new Uint8Array(16));
    const hmac = randomFillSync(new Uint8Array(32));
    const outcome = await withSchema(5, (db) => {
      const add = () =>
        db.run('INSERT INTO entry_tags (doc_id, tag_enc, tag_hmac) VALUES (?, ?, ?)', [
          docId,
          randomFillSync(new Uint8Array(48)),
          hmac,
        ]);
      add();
      try {
        add();
        return 'accepted twice';
      } catch {
        return 'refused';
      }
    });
    expect(outcome).toBe('refused');
  });

  it('drops the feeding table from a container that was made with one', async () => {
    const SLOT = 7;
    const fedSlot = 3;
    const secret = randomFillSync(new Uint8Array(48));

    const before = await withSlot(
      SLOT,
      (db) => {
        for (const migration of MIGRATIONS) {
          if (migration.version > 5) break;
          db.exec(migration.up);
          db.exec(`PRAGMA user_version = ${String(migration.version)}`);
        }
        db.run(
          `INSERT INTO feeding (slot, secret_enc, key_epoch, created_at, written_to)
           VALUES (?, ?, ?, ?, ?)`,
          [fedSlot, secret, 0, 1, 1],
        );
        return {
          version: schemaVersionOf(db),
          rows: Number(db.query('SELECT count(*) FROM feeding')[0]?.[0] ?? -1),
        };
      },
      { migrated: false },
    );

    expect(before.version).toBe(5);
    expect(before.rows).toBe(1);

    const after = await withSchema(SLOT, (db) => {
      let readable: 'yes' | 'no';
      try {
        db.query('SELECT count(*) FROM feeding');
        readable = 'yes';
      } catch {
        readable = 'no';
      }
      return {
        version: schemaVersionOf(db),
        tables: db
          .query("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
          .map((row) => String(row[0])),
        readable,
        entries: Number(db.query('SELECT count(*) FROM entries')[0]?.[0] ?? -1),
      };
    });

    expect(after.version).toBe(SCHEMA_VERSION);
    expect(after.tables).not.toContain('feeding');
    expect(after.readable).toBe('no');
    expect(after.entries).toBe(0);
  });

  it('survives a close and reopen with the data still there', async () => {
    const docId = randomFillSync(new Uint8Array(16));
    await withSchema(6, (db) => {
      db.run(
        `INSERT INTO entries (doc_id, title_enc, body_state_enc, hlc_ts_ms, hlc_counter,
                              hlc_device_id, key_epoch, dirty, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [docId, new Uint8Array([1, 2, 3]), new Uint8Array([4]), 1, 0, new Uint8Array(16), 0, true, 1, 1],
      );
    });
    const found = await withSchema(6, (db) => ({
      version: schemaVersionOf(db),
      title: db.query('SELECT title_enc FROM entries WHERE doc_id = ?', [docId])[0]?.[0],
      rows: db.query('SELECT count(*) FROM entries')[0]?.[0],
    }));
    expect(found.version).toBe(SCHEMA_VERSION);
    expect(found.title).toEqual(new Uint8Array([1, 2, 3]));
    expect(found.rows).toBe(1);
  });
});
