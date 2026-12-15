import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  documentWithText,
  encodeState,
  textOf,
  documentFrom,
  utf8,
  type Argon2idFn,
} from '@wrenmi/core';
import {
  QUANTUM_BYTES,
  SLOT_COUNT,
  loadArgon2id,
} from '@wrenmi/container';

import { createContainerWithVaults } from './creation.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const PASSWORD = 'the vault whose key is about to change';
const ENTRIES = 4;
const TAG = 'travel';

let workspace = '';
let path = '';
let argon2id: Argon2idFn;
let sessions: VaultSessionManager;

describe.skipIf(!addonBuilt)('rotation and the records it re-keys', () => {
  beforeAll(async () => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'rotrecords-'));
    argon2id = await loadArgon2id();
    sessions = new VaultSessionManager(argon2id, {
      deviceIdPath: join(workspace, 'device'),
    });
    path = join(workspace, 'container');
    await createContainerWithVaults({
      path,
      vaults: [{ password: utf8(PASSWORD) }],
      containerBytes: QUANTUM_BYTES * 2 * SLOT_COUNT + 65536,
      argon2id,
      deviceId: sessions.device.bytes,
    });
  }, 600_000);

  afterAll(async () => {
    await sessions?.lock();
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('keeps every entry, its body and its tags readable afterwards', async () => {
    let handle = await sessions.unlock(path, utf8(PASSWORD));
    const before: { title: string; body: string }[] = [];
    for (let i = 0; i < ENTRIES; i++) {
      sessions.require(handle).create({
        title: `entry ${String(i)}`,
        bodyState: encodeState(documentWithText(`body of entry ${String(i)}`)),
        tags: [TAG, `tag-${String(i)}`],
      });
    }
    for (const summary of sessions.require(handle).list({ limit: 100 })) {
      const full = sessions.require(handle).get(summary.docId);
      before.push({
        title: summary.title,
        body: textOf(documentFrom(full?.bodyState ?? new Uint8Array(0))),
      });
    }
    expect(before.length).toBeGreaterThanOrEqual(ENTRIES);
    const taggedBefore = sessions.require(handle).listByTag(TAG, { limit: 100 }).length;
    expect(taggedBefore).toBeGreaterThanOrEqual(ENTRIES);
    expect(sessions.require(handle).setTagColour(TAG, 'fern')).toBe(true);
    sessions.requireNotebooks(handle).create({ title: 'Kept through a rotation', parentId: null });
    sessions.requireFields(handle).create({ name: 'Mood', type: 'choice', options: ['calm'], scope: { kind: 'all' } });
    const photo = sessions.requireBlobs(handle).put(utf8('not really a photograph'), 'image/png', 'balanced');
    sessions.requireBlobs(handle).setDetails(photo.blobId, {
      description: 'Said before the rotation',
      tags: [TAG],
      source: { kind: 'web', address: 'https://news.example/a', savedAt: 1 },
    });
    const versioned = sessions.require(handle).list({ limit: 1 })[0]!.docId;
    sessions
      .require(handle)
      .update(versioned, { bodyState: encodeState(documentWithText('the newer text')) }, { keepVersion: 'session' });
    const versionsBefore = sessions.require(handle).versions(versioned);
    expect(versionsBefore).toHaveLength(1);
    const changed = before.find((b) => b.title === sessions.require(handle).get(versioned)?.title);
    if (changed !== undefined) changed.body = 'the newer text';

    const outcome = await sessions.rotate(handle, utf8(PASSWORD));
    expect(outcome.rotated).toBe(true);
    if (!outcome.rotated) throw new Error('unreachable');
    expect(outcome.keyEpoch).toBe(1);
    expect(outcome.resealed?.entries).toBe(before.length);
    expect(outcome.resealed?.tags).toBeGreaterThanOrEqual(ENTRIES);

    handle = await sessions.unlock(path, utf8(PASSWORD));
    const after = sessions
      .require(handle)
      .list({ limit: 100 })
      .map((summary) => ({
        title: summary.title,
        body: textOf(
          documentFrom(sessions.require(handle).get(summary.docId)?.bodyState ?? new Uint8Array(0)),
        ),
      }));

    expect(after).toEqual(before);
    expect(sessions.require(handle).listByTag(TAG, { limit: 100 }).length).toBe(taggedBefore);
    expect(
      sessions.require(handle).tagsWithColours().find((tag) => tag.name === TAG)?.colour,
    ).toBe('fern');
    expect(sessions.requireNotebooks(handle).list().map((n) => n.title)).toContain('Kept through a rotation');
    expect(sessions.requireFields(handle).list().map((f) => [f.name, f.options])).toEqual([['Mood', ['calm']]]);
    expect(sessions.requireBlobs(handle).storedAsOf(photo.blobId)).toBe('balanced');
    expect(sessions.requireBlobs(handle).metadataOf(photo.blobId)).not.toBeNull();
    expect(sessions.requireBlobs(handle).detailsOf(photo.blobId)).toEqual({
      description: 'Said before the rotation',
      tags: [TAG],
      source: { kind: 'web', address: 'https://news.example/a', savedAt: 1 },
    });
    expect(sessions.requireBlobs(handle).get(photo.blobId)?.mediaType).toBe('image/png');
    const kept = sessions.require(handle).version(versioned, versionsBefore[0]!.versionId);
    expect(kept?.title).toMatch(/^entry /);
    expect(textOf(documentFrom(kept?.bodyState ?? new Uint8Array(0)))).toMatch(/^body of entry /);
    expect((await sessions.verify(handle)).problems).toEqual([]);
  }, 900_000);

  it('reports a password that opens nothing as nothing at all', async () => {
    const handle = await sessions.unlock(path, utf8(PASSWORD));
    const outcome = await sessions.rotate(handle, utf8('not the password'));
    expect(outcome.rotated).toBe(false);
  }, 600_000);
});
