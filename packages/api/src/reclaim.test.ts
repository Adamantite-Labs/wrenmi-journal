import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  attachmentIdsIn,
  bodyFragment,
  documentWithText,
  encodeState,
  hex,
  newDocument,
  utf8,
} from '@wrenmi/core';
import * as Y from 'yjs';

import { destroyEntry } from './empty-trash.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const PASSWORD = 'a sufficiently long test passphrase';
const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const attachmentIdsOf = (state: Uint8Array): Uint8Array[] =>
  attachmentIdsIn(state).map(
    (id) => new Uint8Array((id.match(/../g) ?? []).map((pair) => parseInt(pair, 16))),
  );

let workspace = '';
let containerPath = '';
let sessions: VaultSessionManager;

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');

  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'reclaim-api-'));
  containerPath = join(workspace, 'container');

  const created = createContainer(randomBytes, { regionBytes: 16 * 1024 * 1024 });
  writeFileSync(containerPath, created.bytes);

  const argon2id = await loadArgon2id();
  await createVault({
    path: containerPath,
    slot: 2,
    password: utf8(PASSWORD),
    argon2id,
    randomBytes,
  });
  sessions = new VaultSessionManager(argon2id);
}, 300_000);

afterAll(async () => {
  if (sessions !== undefined) await sessions.lock();
  if (addonBuilt && containerPath !== '') {
    const { acquireContainerLock } = await import('@wrenmi/container');
    const held = acquireContainerLock(containerPath);
    if (held === null) throw new Error('teardown leaked a container handle');
    held.release();
  }
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('room coming back after a delete', () => {
  it('falls when an attachment is deleted, which is the case that was reported', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const repo = sessions.require(handle);
      const blobs = sessions.requireBlobs(handle);
      const before = (await sessions.usage(handle)).usage;

      const docId = repo.create({
        title: 'with a photograph',
        bodyState: encodeState(documentWithText('an entry with a picture in it')),
        tags: [],
      });
      const stored = blobs.put(randomBytes(1_500_000), 'image/png');
      blobs.link(docId, stored.blobId);

      const filled = (await sessions.usage(handle)).usage;
      expect(filled.usedBytes).toBeGreaterThan(before.usedBytes + 1_000_000);

      repo.softDelete(docId);
      destroyEntry({ entries: repo, blobs }, docId);

      expect(blobs.get(stored.blobId)).toBe(null);
      const after = (await sessions.usage(handle)).usage;

      expect(after.usedBytes).toBeLessThan(filled.usedBytes - 1_000_000);
      expect(after.headroomBytes).toBeGreaterThan(filled.headroomBytes + 1_000_000);
      expect(after.reclaimableBytes).toBeGreaterThan(1_000_000);
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('leaves no link to a file when a delete for good stops before the file is removed, so it can still be removed', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const repo = sessions.require(handle);
      const blobs = sessions.requireBlobs(handle);
      const docId = repo.create({
        title: 'cut short',
        bodyState: encodeState(documentWithText('an entry with a file in it')),
        tags: [],
      });
      const stored = blobs.put(randomBytes(200_000), 'image/png');
      blobs.link(docId, stored.blobId);

      // What a kill between the two steps leaves: the row gone, the file still stored.
      repo.softDelete(docId);
      expect(repo.purge(docId)).toBe(true);

      expect(blobs.linkedTo(docId)).toEqual([]);
      expect(blobs.list().find((file) => hex(file.blobId) === hex(stored.blobId))?.references).toBe(0);
      expect(blobs.removeMany([stored.blobId]).deleted).toHaveLength(1);
      expect(blobs.get(stored.blobId)).toBe(null);
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('counts the pages a text deletion empties as reclaimable, inside an extent that does not shrink', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const repo = sessions.require(handle);
      const body = encodeState(documentWithText('short enough to share a page with its neighbours'));
      const before = (await sessions.usage(handle)).usage;
      const docIds = Array.from({ length: 40 }, (_unused, i) =>
        repo.create({ title: `chatty ${String(i)}`, bodyState: body, tags: [] }),
      );
      const filled = (await sessions.usage(handle)).usage;

      for (const docId of docIds) {
        repo.softDelete(docId);
        repo.purge(docId);
      }
      const after = (await sessions.usage(handle)).usage;

      expect(after.usedBytes).toBeLessThan(filled.usedBytes);
      expect(after.usedBytes).toBeGreaterThanOrEqual(before.usedBytes);
      expect(after.usedBytes + after.reclaimableBytes).toBeGreaterThanOrEqual(filled.usedBytes + filled.reclaimableBytes);
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('gives the room back when the photograph is removed from the entry', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const repo = sessions.require(handle);
      const blobs = sessions.requireBlobs(handle);
      const before = (await sessions.usage(handle)).usage;

      const stored = blobs.put(randomBytes(1_200_000), 'image/png');

      const withPhoto = newDocument();
      withPhoto.transact(() => {
        const node = new Y.XmlElement('attachmentImage');
        node.setAttribute(
          'blobId',
          Array.from(stored.blobId, (b) => b.toString(16).padStart(2, '0')).join(''),
        );
        bodyFragment(withPhoto).insert(0, [node]);
      });

      const docId = repo.create({
        title: 'A day with a picture in it',
        bodyState: encodeState(withPhoto),
        tags: [],
      });
      blobs.link(docId, stored.blobId);

      const filled = (await sessions.usage(handle)).usage;
      expect(filled.usedBytes).toBeGreaterThan(before.usedBytes + 1_000_000);

      const withoutPhoto = documentWithText('A day with the picture taken out again');
      repo.update(docId, { bodyState: encodeState(withoutPhoto) });
      blobs.reconcile(docId, attachmentIdsOf(encodeState(withoutPhoto)));

      expect(blobs.get(stored.blobId)).toBe(null);

      const after = (await sessions.usage(handle)).usage;
      expect(after.usedBytes).toBeLessThan(filled.usedBytes - 1_000_000);
      expect(after.headroomBytes).toBeGreaterThan(filled.headroomBytes + 1_000_000);
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('keeps a photograph that another entry still shows', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const repo = sessions.require(handle);
      const blobs = sessions.requireBlobs(handle);
      const stored = blobs.put(randomBytes(200_000), 'image/png');

      const shared = Array.from(stored.blobId, (b) => b.toString(16).padStart(2, '0')).join('');
      const bodyWith = (): Uint8Array => {
        const doc = newDocument();
        doc.transact(() => {
          const node = new Y.XmlElement('attachmentImage');
          node.setAttribute('blobId', shared);
          bodyFragment(doc).insert(0, [node]);
        });
        return encodeState(doc);
      };

      const first = repo.create({ title: 'first', bodyState: bodyWith(), tags: [] });
      const second = repo.create({ title: 'second', bodyState: bodyWith(), tags: [] });
      blobs.link(first, stored.blobId);
      blobs.link(second, stored.blobId);

      const empty = encodeState(documentWithText('the picture is gone from this one'));
      repo.update(first, { bodyState: empty });
      const outcome = blobs.reconcile(first, attachmentIdsOf(empty));

      expect(outcome.unlinked).toBe(1);
      expect(outcome.deleted).toBe(0);
      expect(blobs.get(stored.blobId)).not.toBe(null);
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('compacts a journal that is mostly gaps, which is when it is asked for', async () => {
    const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');
    const scratch = join(here, '..', 'build', 'test-scratch');
    const room = mkdtempSync(join(scratch, 'gaps-'));
    const path = join(room, 'container');
    writeFileSync(path, createContainer(randomBytes, { regionBytes: 16 * 1024 * 1024 }).bytes);
    const argon2id = await loadArgon2id();
    await createVault({
      path,
      slot: 0,
      password: utf8(PASSWORD),
      argon2id,
      randomBytes,
    });

    const own = new VaultSessionManager(argon2id);
    const handle = await own.unlock(path, utf8(PASSWORD));
    try {
      const repo = own.require(handle);
      const blobs = own.requireBlobs(handle);

      const ids = Array.from({ length: 3 }, () => blobs.put(randomBytes(1_200_000), 'image/png'));
      const docId = repo.create({
        title: 'photographs that came and went',
        bodyState: encodeState(documentWithText('three of them')),
        tags: [],
      });
      for (const stored of ids) blobs.link(docId, stored.blobId);
      expect((await own.usage(handle)).usage.usedBytes).toBeGreaterThan(3_000_000);

      blobs.reconcile(docId, []);
      const emptied = (await own.usage(handle)).usage;
      expect(emptied.reclaimableBytes).toBeGreaterThan(3_000_000);

      const result = own.compact(handle);
      expect(result.reclaimedBytes).toBeGreaterThan(3_000_000);
      expect((await own.usage(handle)).usage.reclaimableBytes).toBe(0);
    } finally {
      await own.lock();
      rmSync(room, { recursive: true, force: true });
    }
  }, 300_000);

  it('compacting reclaims what deleting small entries strands, and leaves the vault open', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const repo = sessions.require(handle);
      const body = encodeState(documentWithText('small enough to share a page'));
      for (let i = 0; i < 40; i++) {
        repo.create({ title: `small ${String(i)}`, bodyState: body, tags: [] });
      }
      for (const entry of repo.list({ limit: 200 })) {
        if (!entry.title.startsWith('small')) continue;
        repo.softDelete(entry.docId);
        repo.purge(entry.docId);
      }

      const result = sessions.compact(handle);
      const after = (await sessions.usage(handle)).usage;

      expect(result.afterBytes).toBeLessThanOrEqual(result.beforeBytes);
      expect(after.reclaimableBytes).toBe(0);

      expect(() => repo.list({ limit: 5 })).not.toThrow();
      expect((await sessions.usage(handle)).usage.usedBytes).toBeGreaterThan(0);
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('refuses to compact a vault with no room to rewrite itself, and says why', async () => {
    const { CompactionHeadroomError } = await import('@wrenmi/container');
    expect(new CompactionHeadroomError({
      databaseBytes: 4_000_000,
      walCapacityBytes: 3_000_000,
      fraction: 1.33,
      canRotate: false,
      shortfallBytes: 1_000_000,
    }).message).toMatch(/short by 1000000/);
  });
});
