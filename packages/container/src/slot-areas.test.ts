import { createDecipheriv, randomFillSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createContainer } from './create.js';
import {
  QUANTUM_BYTES,
  WAL_FILE_HEADER_BYTES,
  WAL_FRAME_BYTES,
  deriveGeometry,
  walCheckpointPages,
  type SlotGeometry,
} from './geometry.js';
import { newSlotHeader, type SlotHeader } from './slot-header.js';
import type { MountedSlot } from './vfs.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonPath = join(here, '..', 'build', 'Release', 'wrenmi_vfs.node');
const addonBuilt = existsSync(addonPath);

const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const SLOT = 1;
const ROWS = 24;
const UNIT = 4096;
const LOG_KIND = 1;
const LOG_MAGIC = 0x377f0682;

interface Sizes {
  dbSize: number;
  walSize: number;
  journalSize: number;
}

let workspace = '';
let file = '';
let header: SlotHeader;
let slot: SlotGeometry;
let regionKey: Uint8Array;
let sizes: Sizes = { dbSize: 0, walSize: 0, journalSize: 0 };

// The log area read with OpenSSL's AES-256-XTS: data units of 4096 bytes, numbered from the area's start.
function readLog(units: number): Buffer {
  const at = slot.offset + slot.subRegions.metaBytes + slot.subRegions.mainBytes;
  const stored = readFileSync(file).subarray(at, at + units * UNIT);
  const out = Buffer.alloc(stored.length);
  for (let unit = 0; unit < units; unit++) {
    const iv = Buffer.alloc(16);
    iv.writeBigUInt64LE(BigInt(unit), 0);
    iv[8] = LOG_KIND;
    const cipher = createDecipheriv('aes-256-xts', regionKey, iv);
    Buffer.concat([cipher.update(stored.subarray(unit * UNIT, (unit + 1) * UNIT)), cipher.final()]).copy(out, unit * UNIT);
  }
  return out;
}

const holdsLog = (log: Buffer): boolean => ((log.readUInt32BE(0) & 0xfffffffe) >>> 0) === LOG_MAGIC;

const BIG_ROW = `INSERT INTO entries(body) VALUES('${'y'.repeat(3000)}')`;

// How many 4096-byte blocks of the database area differ between two copies of the file, from one length to another.
function blocksChanged(before: Buffer, after: Buffer, from: number, to: number): { changed: number; of: number } {
  const start = slot.offset + slot.subRegions.metaBytes;
  let changed = 0;
  for (let at = from; at < to; at += UNIT) {
    if (!before.subarray(start + at, start + at + UNIT).equals(after.subarray(start + at, start + at + UNIT))) changed++;
  }
  return { changed, of: (to - from) / UNIT };
}

async function session<T>(work: (db: MountedSlot) => T): Promise<T> {
  const { acquireContainerLock } = await import('./lock.js');
  const { mountSlot } = await import('./vfs.js');
  const lock = acquireContainerLock(file);
  if (lock === null) throw new Error('the container is still locked by another process');
  try {
    const mounted = mountSlot({ path: file, slot, header, sizes });
    try {
      return work(mounted);
    } finally {
      sizes = mounted.close();
    }
  } finally {
    lock.release();
  }
}

// Opens the slot as mountSlot does, runs the statements, and is killed before it can close.
async function killedWhileOpen(statements: readonly string[]): Promise<void> {
  const { deriveFromMasterKey } = await import('@wrenmi/core');
  const script = `
    const addon = require(${JSON.stringify(addonPath)});
    addon.register();
    if (addon.lockAcquire(${JSON.stringify(file)}) === undefined) process.exit(3);
    const h = addon.mount({
      path: ${JSON.stringify(file)}, slot: ${String(SLOT)},
      regionOffset: ${String(slot.offset)}, metaBytes: ${String(slot.subRegions.metaBytes)},
      mainBytes: ${String(slot.subRegions.mainBytes)}, walBytes: ${String(slot.subRegions.walBytes)},
      journalBytes: ${String(slot.subRegions.journalBytes)},
      dbSize: ${String(sizes.dbSize)}, walSize: ${String(sizes.walSize)}, journalSize: 0,
      key: new Uint8Array(Buffer.from(process.argv[2], 'hex')),
      cipherSalt: new Uint8Array(Buffer.from(process.argv[3], 'hex')),
      regionKey: new Uint8Array(Buffer.from(process.argv[4], 'hex')),
    });
    addon.exec(h, 'PRAGMA locking_mode=EXCLUSIVE');
    addon.exec(h, 'PRAGMA journal_mode=WAL');
    addon.exec(h, 'PRAGMA wal_autocheckpoint=${String(walCheckpointPages(slot.subRegions.walBytes))}');
    addon.exec(h, 'PRAGMA journal_size_limit=${String(slot.subRegions.walBytes)}');
    addon.query(h, 'SELECT count(*) FROM sqlite_schema');
    addon.settleLength(h);
    for (const sql of ${JSON.stringify(statements)}) addon.exec(h, sql);
    require('node:fs').writeSync(1, 'written');
    process.kill(process.pid, 'SIGKILL');
  `;
  // In a file: the statements are longer than a Windows command line may be.
  const scriptFile = join(workspace, 'killed.cjs');
  writeFileSync(scriptFile, script);
  const child = spawnSync(
    process.execPath,
    [
      scriptFile,
      Buffer.from(deriveFromMasterKey(header.masterKey, 'db')).toString('hex'),
      Buffer.from(header.dbKeySalt).toString('hex'),
      Buffer.from(regionKey).toString('hex'),
    ],
    { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 60_000 },
  );
  expect(child.stdout, 'the writing process did not get as far as being killed').toBe('written');
  // Windows has no signals: a killed process ends with exit code 1.
  expect(process.platform === 'win32' ? child.status : child.signal, 'the writing process was not killed while the slot was open').toBe(
    process.platform === 'win32' ? 1 : 'SIGKILL',
  );
}

beforeAll(async () => {
  if (!addonBuilt) return;
  const { deriveRegionKeys } = await import('@wrenmi/core');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'log-area-'));
  file = join(workspace, 'container.bin');
  writeFileSync(file, createContainer(random, { regionBytes: QUANTUM_BYTES * 8, tailBytes: 64 }).bytes);
  header = newSlotHeader(random, random(32), Date.now());
  slot = deriveGeometry(readFileSync(file).length).slots[SLOT]!;
  regionKey = deriveRegionKeys(header.masterKey);
  await session((db) => {
    db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT)');
    db.exec("INSERT INTO entries(body) VALUES('seed')");
  });
});

afterAll(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('the log area of a slot', () => {
  it('holds no log after a session that closed', () => {
    expect(holdsLog(readLog(1))).toBe(false);
  });

  it('is left as it was by a session that wrote nothing, and by a checkpoint in one', async () => {
    const before = readFileSync(file);
    const rows = await session((db) => {
      const counted = Number(db.query('SELECT count(*) FROM entries')[0]?.[0]);
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      return counted;
    });
    expect(rows).toBe(1);
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it('holds, after a kill, a log that AES-256-XTS from another library reads', async () => {
    await killedWhileOpen(Array.from({ length: ROWS }, () => BIG_ROW));

    const units = Math.ceil((WAL_FILE_HEADER_BYTES + ROWS * WAL_FRAME_BYTES) / UNIT);
    const log = readLog(units);
    expect(holdsLog(log)).toBe(true);
    expect(log.readUInt32BE(4)).toBe(3007000);
    expect(log.readUInt32BE(8)).toBe(UNIT);

    // Every frame carries the header's two salts; they fall at a different place in each data unit.
    const salts = log.subarray(16, 24);
    let frames = 0;
    for (let at = WAL_FILE_HEADER_BYTES; at + WAL_FRAME_BYTES <= log.length; at += WAL_FRAME_BYTES) {
      if (!log.subarray(at + 8, at + 16).equals(salts)) break;
      expect(log.readUInt32BE(at)).toBeGreaterThan(0);
      frames++;
    }
    expect(frames).toBeGreaterThanOrEqual(ROWS);
  });

  it('is recovered at the next opening, and holds no log once that session has closed', async () => {
    const before = readFileSync(file);
    const rows = await session((db) => Number(db.query('SELECT count(*) FROM entries')[0]?.[0]));
    expect(rows).toBe(1 + ROWS);
    expect(holdsLog(readLog(1))).toBe(false);
    expect(readFileSync(file).equals(before)).toBe(false);

    const settled = readFileSync(file);
    expect(await session((db) => Number(db.query('SELECT count(*) FROM entries')[0]?.[0]))).toBe(1 + ROWS);
    expect(readFileSync(file).equals(settled)).toBe(true);
  });

  it('keeps none of the frames a killed session wrote, once the next session has closed', async () => {
    await killedWhileOpen(Array.from({ length: ROWS }, () => BIG_ROW));
    const at = slot.offset + slot.subRegions.metaBytes + slot.subRegions.mainBytes;
    const left = Buffer.from(readFileSync(file).subarray(at, at + slot.subRegions.walBytes));
    const log = readLog(slot.subRegions.walBytes / UNIT);
    expect(holdsLog(log)).toBe(true);
    const salts = log.subarray(16, 24);
    let frames = 0;
    for (let o = WAL_FILE_HEADER_BYTES; o + WAL_FRAME_BYTES <= log.length; o += WAL_FRAME_BYTES) {
      if (!log.subarray(o + 8, o + 16).equals(salts)) break;
      frames++;
    }
    expect(frames).toBeGreaterThanOrEqual(ROWS);
    const end = WAL_FILE_HEADER_BYTES + frames * WAL_FRAME_BYTES;

    // The next session writes nothing, so it knows of no log of its own.
    await session((db) => db.query('SELECT count(*) FROM entries'));
    const after = readFileSync(file).subarray(at, at + slot.subRegions.walBytes);
    let kept = 0;
    let beyond = 0;
    for (let lo = 0; lo < left.length; lo += UNIT) {
      const same = left.subarray(lo, lo + UNIT).equals(after.subarray(lo, lo + UNIT));
      if (lo + UNIT <= end && same) kept++;
      if (lo >= end && !same) beyond++;
    }
    expect(kept, 'blocks of the killed session’s frames still in the log area').toBe(0);
    expect(beyond, 'blocks changed past the frames it left').toBe(0);
    expect(holdsLog(readLog(1))).toBe(false);
  });

  it('holds no log after a session that wrote', async () => {
    const before = readFileSync(file);
    await session((db) => db.exec("INSERT INTO entries(body) VALUES('one more')"));
    expect(holdsLog(readLog(1))).toBe(false);
    expect(readFileSync(file).equals(before)).toBe(false);
  });
});

describe.skipIf(!addonBuilt)('the database area of a slot, once the database is shorter', () => {
  const count = (db: MountedSlot): number => Number(db.query('SELECT count(*) FROM entries')[0]?.[0]);

  it('has the pages the shorter database left behind overwritten, and nothing else past its end', async () => {
    await session((db) => db.exec("DELETE FROM entries WHERE body <> 'seed'"));
    const long = sizes.dbSize;
    const before = readFileSync(file);

    const rows = await session((db) => {
      db.exec('VACUUM');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      return count(db);
    });
    const after = readFileSync(file);

    expect(rows).toBe(1);
    expect(sizes.dbSize).toBeLessThan(long);
    const left = blocksChanged(before, after, sizes.dbSize, long);
    expect(left.of).toBeGreaterThan(10);
    expect(left.changed).toBe(left.of);
    expect(blocksChanged(before, after, long, slot.subRegions.mainBytes).changed).toBe(0);
  });

  it('has them overwritten at the next opening when the process died before it could', async () => {
    await session((db) => {
      for (let i = 0; i < ROWS; i++) db.exec(BIG_ROW);
    });
    await session((db) => db.exec("DELETE FROM entries WHERE body <> 'seed'"));
    const long = sizes.dbSize;
    const before = readFileSync(file);

    await killedWhileOpen(['VACUUM']);
    const killed = readFileSync(file);
    expect(blocksChanged(before, killed, 0, slot.subRegions.mainBytes).changed).toBe(0);

    const rows = await session(count);
    const after = readFileSync(file);

    expect(rows).toBe(1);
    expect(sizes.dbSize).toBeLessThan(long);
    const left = blocksChanged(before, after, sizes.dbSize, long);
    expect(left.of).toBeGreaterThan(10);
    expect(left.changed).toBe(left.of);
    expect(blocksChanged(before, after, long, slot.subRegions.mainBytes).changed).toBe(0);
    expect(holdsLog(readLog(1))).toBe(false);
  });
});
