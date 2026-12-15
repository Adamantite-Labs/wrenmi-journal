import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createContainer } from './create.js';
import { acquireContainerLock, type ContainerLock } from './lock.js';
import { QUANTUM_BYTES, SLOT_COUNT, subRegionsFor, type ContainerGeometry } from './geometry.js';
import { newSlotHeader, type SlotHeader } from './slot-header.js';

const addonBuilt = existsSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'Release', 'wrenmi_vfs.node'),
);

let workspace = '';

const containers: {
  path: string;
  geometry: ContainerGeometry;
  original: Uint8Array;
  lock: ContainerLock | null;
}[] = [];

function containerNames(): string[] {
  return containers.map((container) => container.path.slice(workspace.length + 1)).sort();
}

function at(index: number): {
  path: string;
  slot: ContainerGeometry['slots'][number];
  original: Uint8Array;
} {
  while (containers.length <= Math.floor(index / SLOT_COUNT)) {
    const path = join(workspace, `container-${String(containers.length)}.bin`);
    const created = createContainer(fill, { regionBytes: QUANTUM_BYTES, tailBytes: 1234 });
    writeFileSync(path, created.bytes);
    const lock = acquireContainerLock(path);
    expect(lock).not.toBeNull();
    containers.push({ path, geometry: created.geometry, original: created.bytes, lock });
  }
  const container = containers[Math.floor(index / SLOT_COUNT)]!;
  return {
    path: container.path,
    slot: container.geometry.slots[index % SLOT_COUNT]!,
    original: container.original,
  };
}

function fill(n: number): Uint8Array {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = (Math.imul(i + 7, 2654435761) >>> 24) & 0xff;
  return b;
}

const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const headers = new Map<number, SlotHeader>();
function headerFor(slot: number): SlotHeader {
  let header = headers.get(slot);
  if (header === undefined) {
    header = newSlotHeader(random, random(32), Date.now());
    headers.set(slot, header);
  }
  return header;
}

beforeAll(() => {
  if (!addonBuilt) return;
  const scratch = join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'vfs-'));
});

afterAll(() => {
  for (const container of containers) container.lock?.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('a database lives inside a slot', () => {
  it('writes and reads back, with integrity intact', async () => {
    const { mountSlot } = await import('./vfs.js');
    const slot = mountSlot({
      ...at(3),
      header: headerFor(3),
      sizes: { dbSize: 0, walSize: 0, journalSize: 0 },
    });
    slot.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT)');
    slot.exec('BEGIN');
    for (let i = 0; i < 200; i++) slot.exec(`INSERT INTO entries(body) VALUES('row ${String(i)}')`);
    slot.exec('COMMIT');

    expect(slot.query('SELECT count(*) FROM entries')[0]?.[0]).toBe(200);
    expect(slot.query('PRAGMA integrity_check')[0]?.[0]).toBe('ok');
    expect(slot.query('PRAGMA journal_mode')[0]?.[0]).toBe('wal');
    slot.close();
  });

  it('round-trips a blob through bound parameters, byte for byte', async () => {
    const { withMountedSlot } = await import('./vfs.js');
    const envelope = new Uint8Array([0x00, 0xff, 0x41, 0x00, 0xfe, 0x00, 0x00, 0x80]);
    const docId = randomFillSync(new Uint8Array(16));
    const empty = new Uint8Array(0);

    await withMountedSlot(
      { ...at(2), header: headerFor(2), sizes: { dbSize: 0, walSize: 0, journalSize: 0 } },
      (slot) => {
        slot.exec('CREATE TABLE records(doc_id BLOB PRIMARY KEY, body_enc BLOB, pad BLOB, note TEXT)');
        const written = slot.run(
          'INSERT INTO records(doc_id, body_enc, pad, note) VALUES(?, ?, ?, ?)',
          [docId, envelope, empty, null],
        );
        expect(written.changes).toBe(1);

        const [row] = slot.query('SELECT doc_id, body_enc, pad, note FROM records WHERE doc_id = ?', [
          docId,
        ]);
        expect(row?.[0]).toBeInstanceOf(Uint8Array);
        expect(row?.[0]).toEqual(docId);
        expect(row?.[1]).toEqual(envelope);
        expect((row?.[1] as Uint8Array).length).toBe(envelope.length);
        expect(row?.[2]).toBeInstanceOf(Uint8Array);
        expect((row?.[2] as Uint8Array).length).toBe(0);
        expect(row?.[3]).toBeNull();
      },
    );
  });

  it('reports how many rows a write touched', async () => {
    const { withMountedSlot } = await import('./vfs.js');
    await withMountedSlot(
      { ...at(5), header: headerFor(5), sizes: { dbSize: 0, walSize: 0, journalSize: 0 } },
      (slot) => {
        slot.exec('CREATE TABLE run_counts(id INTEGER PRIMARY KEY, v INTEGER)');
        expect(slot.run('INSERT INTO run_counts(v) VALUES(?)', [1]).changes).toBe(1);
        expect(slot.run('INSERT INTO run_counts(v) VALUES(?)', [2]).changes).toBe(1);
        expect(slot.run('UPDATE run_counts SET v = ? WHERE id = ?', [9, 1]).changes).toBe(1);
        expect(slot.run('UPDATE run_counts SET v = ? WHERE id = ?', [9, 404]).changes).toBe(0);
        expect(slot.run('DELETE FROM run_counts WHERE v = ?', [9]).changes).toBe(1);
      },
    );
  });

  it('binds a value rather than splicing it into the SQL', async () => {
    const { withMountedSlot } = await import('./vfs.js');
    await withMountedSlot(
      { ...at(6), header: headerFor(6), sizes: { dbSize: 0, walSize: 0, journalSize: 0 } },
      (slot) => {
        slot.exec('CREATE TABLE notes(body TEXT)');
        const hostile = "'); DROP TABLE notes; --";
        slot.run('INSERT INTO notes(body) VALUES(?)', [hostile]);

        expect(slot.query('SELECT body FROM notes')[0]?.[0]).toBe(hostile);
        expect(slot.query("SELECT count(*) FROM sqlite_schema WHERE name = 'notes'")[0]?.[0]).toBe(1);
      },
    );
  });

  it('refuses a parameter count that does not match the statement', async () => {
    const { withMountedSlot } = await import('./vfs.js');
    await withMountedSlot(
      { ...at(7), header: headerFor(7), sizes: { dbSize: 0, walSize: 0, journalSize: 0 } },
      (slot) => {
        slot.exec('CREATE TABLE param_check(a, b)');
        expect(() => slot.run('INSERT INTO param_check(a, b) VALUES(?, ?)', [1])).toThrow(/2 parameter/);
        expect(() => slot.run('INSERT INTO param_check(a, b) VALUES(?, ?)', [1, 2, 3])).toThrow(/2 parameter/);
        expect(slot.query('SELECT count(*) FROM param_check')[0]?.[0]).toBe(0);
      },
    );
  });

  it('keeps an integer an integer, so an HLC counter compares exactly', async () => {
    const { withMountedSlot } = await import('./vfs.js');
    await withMountedSlot(
      { ...at(2), header: headerFor(2), sizes: { dbSize: 0, walSize: 0, journalSize: 0 } },
      (slot) => {
        slot.exec('CREATE TABLE int_types(ts INTEGER, counter INTEGER)');
        slot.run('INSERT INTO int_types(ts, counter) VALUES(?, ?)', [1_756_000_000_000, 3]);
        expect(slot.query('SELECT typeof(ts), typeof(counter) FROM int_types')[0]).toEqual([
          'integer',
          'integer',
        ]);
        expect(slot.query('SELECT ts, counter FROM int_types WHERE counter = ?', [3])[0]).toEqual([
          1_756_000_000_000,
          3,
        ]);
      },
    );
  });

  it('creates no sibling files, which is the whole point', async () => {
    const { withMountedSlot } = await import('./vfs.js');
    await withMountedSlot(
      { ...at(1), header: headerFor(1), sizes: { dbSize: 0, walSize: 0, journalSize: 0 } },
      (slot) => {
        slot.exec('CREATE TABLE t(x)');
        slot.exec("INSERT INTO t VALUES('a')");
        expect(readdirSync(workspace).sort()).toEqual(containerNames());
      },
    );
    expect(readdirSync(workspace).sort()).toEqual(containerNames());
  });

  it('never asks for a file the container cannot provide', async () => {
    const { withMountedSlot } = await import('./vfs.js');
    const { result } = await withMountedSlot(
      { ...at(2), header: headerFor(2), sizes: { dbSize: 0, walSize: 0, journalSize: 0 } },
      (slot) => {
        slot.exec('CREATE TABLE t(x)');
        slot.exec('CREATE INDEX i ON t(x)');
        slot.exec('BEGIN');
        for (let i = 0; i < 50; i++) slot.exec(`INSERT INTO t VALUES(${String(i)})`);
        slot.exec('COMMIT');
        slot.exec('VACUUM');
        return slot.status();
      },
    );
    expect(result.strayOpens, result.lastStray).toBe(0);
  });

  it('does not grow the container file', async () => {
    const { withMountedSlot } = await import('./vfs.js');
    const before = statSync(at(5).path).size;
    await withMountedSlot(
      { ...at(5), header: headerFor(5), sizes: { dbSize: 0, walSize: 0, journalSize: 0 } },
      (slot) => {
        slot.exec('CREATE TABLE t(x TEXT)');
        slot.exec('BEGIN');
        for (let i = 0; i < 300; i++) slot.exec(`INSERT INTO t VALUES('${'x'.repeat(50)}')`);
        slot.exec('COMMIT');
      },
    );
    expect(statSync(at(5).path).size).toBe(before);
  });

  it('round-trips sizes through the caller, as the sealed header will', async () => {
    const { withMountedSlot } = await import('./vfs.js');
    const { sizes } = await withMountedSlot(
      { ...at(6), header: headerFor(6), sizes: { dbSize: 0, walSize: 0, journalSize: 0 } },
      (slot) => {
        slot.exec('CREATE TABLE t(x)');
        slot.exec("INSERT INTO t VALUES('persisted')");
      },
    );
    expect(sizes.dbSize).toBeGreaterThan(0);

    const { result } = await withMountedSlot(
      { ...at(6), header: headerFor(6), sizes },
      (slot) => slot.query("SELECT x FROM t")[0]?.[0],
    );
    expect(result).toBe('persisted');
  });

  it('leaves neighbouring slots byte-identical', async () => {
    const { withMountedSlot } = await import('./vfs.js');
    const neighbour = at(4);
    await withMountedSlot(
      { ...at(3), header: headerFor(3), sizes: { dbSize: 0, walSize: 0, journalSize: 0 } },
      (slot) => {
        slot.exec('CREATE TABLE IF NOT EXISTS t(x)');
        slot.exec('BEGIN');
        for (let i = 0; i < 100; i++) slot.exec(`INSERT INTO t VALUES(${String(i)})`);
        slot.exec('COMMIT');
      },
    );
    const onDisk = readFileSync(neighbour.path);
    const from = neighbour.slot.offset;
    const to = neighbour.slot.offset + neighbour.slot.regionBytes;
    expect(Buffer.compare(onDisk.subarray(from, to), Buffer.from(neighbour.original.subarray(from, to)))).toBe(0);
  });

  it('refuses to write past the slot region', async () => {
    const { mountSlot } = await import('./vfs.js');
    const sub = subRegionsFor(at(7).slot.regionBytes);
    const slot = mountSlot({
      ...at(7),
      header: headerFor(7),
      sizes: { dbSize: 0, walSize: 0, journalSize: 0 },
    });
    slot.exec('CREATE TABLE big(x TEXT)');
    expect(() => {
      slot.exec('BEGIN');
      for (let i = 0; i < 20000; i++) {
        slot.exec(`INSERT INTO big VALUES('${'y'.repeat(200)}')`);
      }
      slot.exec('COMMIT');
    }).toThrow();
    expect(sub.mainBytes).toBeGreaterThan(0);
    try {
      slot.close();
    } catch { /* ignored */ }
    expect(statSync(at(7).path).size).toBe(readFileSync(at(7).path).length);
  });

  it('lets a VACUUM make the database longer, reading past its end as nothing', async () => {
    const { withMountedSlot } = await import('./vfs.js');
    const { sizes } = await withMountedSlot(
      { ...at(8), header: headerFor(8), sizes: { dbSize: 0, walSize: 0, journalSize: 0 } },
      (slot) => {
        slot.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, k BLOB NOT NULL)');
        slot.exec('BEGIN');
        for (let i = 0; i < 200; i++) slot.run('INSERT INTO t (k) VALUES (?)', [random(16)]);
        slot.exec('COMMIT');
      },
    );

    const { result } = await withMountedSlot({ ...at(8), header: headerFor(8), sizes }, (slot) => {
      const pages = (): number => Number(slot.query('PRAGMA page_count')[0]?.[0]);
      const before = pages();
      slot.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      slot.exec('PRAGMA auto_vacuum = FULL');
      slot.exec('VACUUM');
      return { before, after: pages(), integrity: slot.query('PRAGMA integrity_check')[0]?.[0] };
    });
    expect(result.after).toBeGreaterThan(result.before);
    expect(result.integrity).toBe('ok');
  });

  it('rejects use after close', async () => {
    const { mountSlot } = await import('./vfs.js');
    const slot = mountSlot({
      ...at(0),
      header: headerFor(0),
      sizes: { dbSize: 0, walSize: 0, journalSize: 0 },
    });
    slot.close();
    expect(() => slot.exec('SELECT 1')).toThrow(/no longer mounted/);
  });
});
