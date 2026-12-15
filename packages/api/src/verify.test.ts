import { randomFillSync } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ascii, documentWithText, encodeState, hkdfSha512, utf8, type Argon2idFn } from '@wrenmi/core';

import { VaultSessionManager } from './vault-session.js';

const ON_A_MAC = process.platform === 'darwin' ? 120_000 : undefined;

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'));

const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const argon2id: Argon2idFn = async (password, salt, params) =>
  Promise.resolve(hkdfSha512(Uint8Array.from([...password, ...salt]), ascii(`stub/${String(params.m)}`), params.dkLen));

const PASSWORD = 'the journal being checked';
const OTHER = 'a journal it must say nothing about';
const SLOT = 2;
const PHOTO = random(4 * 64 * 1024 + 1234);

let scratch = '';
let pristine = '';
let made: { entry: Uint8Array; photo: Uint8Array };

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

function copy(name: string): string {
  const path = join(scratch, name);
  copyFileSync(pristine, path);
  return path;
}

async function tamper(path: string, sql: string, params: (Uint8Array | number)[]): Promise<void> {
  const { acquireContainerLock, openVault } = await import('@wrenmi/container');
  const lock = acquireContainerLock(path);
  try {
    const vault = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes: random });
    if (vault === null) throw new Error('did not open');
    try {
      vault.db.run(sql, params);
    } finally {
      await vault.close();
    }
  } finally {
    lock?.release();
  }
}

const flipped = (value: Uint8Array, at: number): Uint8Array => {
  const out = Uint8Array.from(value);
  out[at] = out[at]! ^ 0x04;
  return out;
};

async function verifyAt(path: string) {
  const sessions = new VaultSessionManager(argon2id);
  const handle = await sessions.unlock(path, utf8(PASSWORD));
  try {
    return await sessions.verify(handle);
  } finally {
    await sessions.lock();
  }
}

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault } = await import('@wrenmi/container');
  const root = join(here, '..', 'build', 'test-scratch');
  mkdirSync(root, { recursive: true });
  scratch = mkdtempSync(join(root, 'verify-'));
  pristine = join(scratch, 'pristine');
  writeFileSync(pristine, createContainer(random, { regionBytes: 8 * 1024 * 1024 }).bytes);
  await createVault({ path: pristine, slot: SLOT, password: utf8(PASSWORD), argon2id, randomBytes: random });
  await createVault({ path: pristine, slot: 0, password: utf8(OTHER), argon2id, randomBytes: random });

  const sessions = new VaultSessionManager(argon2id);
  const handle = await sessions.unlock(pristine, utf8(PASSWORD));
  const notebooks = sessions.requireNotebooks(handle);
  const outer = notebooks.create({ title: 'Travel', parentId: null });
  const inner = notebooks.create({ title: 'Lakes', parentId: outer });
  const entries = sessions.require(handle);
  const entry = entries.create({
    title: 'Walchensee',
    bodyState: encodeState(documentWithText('Stopped above the lake on the way up.')),
    tags: ['cars', 'mountains'],
    notebookId: inner,
  });
  entries.create({
    title: 'Receipts',
    bodyState: encodeState(documentWithText('Kept for the tax return.')),
    tags: ['paperwork'],
    notebookId: outer,
  });
  const blobs = sessions.requireBlobs(handle);
  const photo = blobs.put(PHOTO, 'image/png', 'as-supplied');
  blobs.link(entry, photo.blobId);
  await sessions.lock();
  made = { entry, photo: photo.blobId };
}, 300_000);

afterAll(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('verify', () => {
  it('reports a healthy journal as healthy, having opened everything in it', async () => {
    const report = await verifyAt(copy('healthy'));
    expect(report.problems).toEqual([]);
    expect(report.healthy).toBe(true);
    expect(report.checked.entries).toBe(2);
    expect(report.checked.tags).toBe(3);
    expect(report.checked.notebooks).toBeGreaterThanOrEqual(2);
    expect(report.checked.attachments).toBe(1);
    expect(report.checked.chunks).toBe(5);
    expect(report.checked.pages).toBeGreaterThan(5);
  }, ON_A_MAC);

  it('writes nothing: the file is byte-identical before and after', async () => {
    const path = copy('read-only');
    const sessions = new VaultSessionManager(argon2id);
    const handle = await sessions.unlock(path, utf8(PASSWORD));
    try {
      const before = readFileSync(path);
      await sessions.verify(handle);
      await sessions.verify(handle);
      expect(readFileSync(path).equals(before)).toBe(true);
    } finally {
      await sessions.lock();
    }
  }, ON_A_MAC);

  it('finds a single flipped bit in a record envelope, and names the entry', async () => {
    const path = copy('envelope');
    const { openVault, acquireContainerLock } = await import('@wrenmi/container');
    const lock = acquireContainerLock(path);
    let title: Uint8Array;
    try {
      const vault = (await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes: random }))!;
      title = vault.db.query('SELECT title_enc FROM entries WHERE doc_id = ?', [made.entry])[0]![0] as Uint8Array;
      await vault.close();
    } finally {
      lock?.release();
    }
    await tamper(path, 'UPDATE entries SET title_enc = ? WHERE doc_id = ?', [flipped(title, title.length - 5), made.entry]);

    const report = await verifyAt(path);
    expect(report.healthy).toBe(false);
    expect(report.problems).toEqual([expect.objectContaining({ kind: 'entry-title', id: hex(made.entry) })]);
  }, ON_A_MAC);

  it('finds a single flipped bit in an attachment chunk, and names the entry that shows it', async () => {
    const path = copy('chunk');
    const { openVault, acquireContainerLock } = await import('@wrenmi/container');
    const lock = acquireContainerLock(path);
    let chunk: Uint8Array;
    try {
      const vault = (await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes: random }))!;
      chunk = vault.db.query('SELECT data FROM blob_chunks WHERE blob_id = ? AND idx = 3', [made.photo])[0]![0] as Uint8Array;
      await vault.close();
    } finally {
      lock?.release();
    }
    await tamper(path, 'UPDATE blob_chunks SET data = ? WHERE blob_id = ? AND idx = 3', [flipped(chunk, 4000), made.photo]);

    const report = await verifyAt(path);
    expect(report.healthy).toBe(false);
    expect(report.problems).toEqual([
      expect.objectContaining({ kind: 'attachment-chunk', id: hex(made.photo), entries: [hex(made.entry)] }),
    ]);
    expect(report.problems[0]!.detail).toContain('chunk 3 of 5');
  }, ON_A_MAC);

  it('finds a single flipped bit in a database page, below anything SQL can see', async () => {
    const path = copy('page');
    const bytes = Buffer.from(readFileSync(path));
    const { deriveGeometry } = await import('@wrenmi/container');
    const slot = deriveGeometry(bytes.length).slots[SLOT]!;
    const pages = (await verifyAt(copy('page-count'))).checked.pages;
    const at = slot.offset + slot.subRegions.metaBytes + (pages - 1) * 4096 + 1000;
    bytes[at] = bytes[at]! ^ 0x01;
    writeFileSync(path, bytes);

    const report = await verifyAt(path);
    expect(report.healthy).toBe(false);
    expect(report.problems.some((problem) => problem.kind === 'database')).toBe(true);
  }, ON_A_MAC);

  it('finds a damaged copy of what opens the journal, while the other copy carries it', async () => {
    const path = copy('metadata');
    const sessions = new VaultSessionManager(argon2id);
    const handle = await sessions.unlock(path, utf8(PASSWORD));
    try {
      const bytes = Buffer.from(readFileSync(path));
      const mirror = 4096 * (1 + SLOT);
      randomFillSync(bytes.subarray(mirror + 600, mirror + 4096));
      writeFileSync(path, bytes);
      const report = await sessions.verify(handle);
      expect(report.problems).toEqual([expect.objectContaining({ kind: 'metadata-copy' })]);
    } finally {
      await sessions.lock();
    }
  }, ON_A_MAC);

  it('says nothing that depends on the other journal in the container', async () => {
    const alone = join(scratch, 'alone');
    const bytes = Buffer.from(readFileSync(pristine));
    randomFillSync(bytes.subarray(65536 + 6 * deriveR(bytes.length), 65536 + 6 * deriveR(bytes.length) + 4096));
    randomFillSync(bytes.subarray(4096 * 7, 4096 * 8));
    writeFileSync(alone, bytes);
    const shared = await verifyAt(copy('shared'));
    const single = await verifyAt(alone);
    expect(single).toEqual(shared);
    expect(Object.keys(shared).sort()).toEqual(['checked', 'healthy', 'problems']);
    expect(JSON.stringify(shared)).not.toMatch(/slot/i);
  }, ON_A_MAC);
});

function deriveR(size: number): number {
  return Math.floor((size - 65536) / 8 / 4096) * 4096;
}
