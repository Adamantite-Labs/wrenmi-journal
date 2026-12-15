import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { encodeState, documentWithText, utf8, type Argon2idFn } from '@wrenmi/core';
import type { ChangeImageMetadataResponse, ImageMetadataResponse } from '@wrenmi/api-contract';

import { buildRoutes } from './routes.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'));

const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const PASSWORD = 'image-metadata-test-vault';
const SERIAL = 'BODY-SERIAL-4242';

const text = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));
const be16 = (v: number): number[] => [v >> 8, v & 0xff];
const be32 = (v: number): number[] => [(v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];

function photograph(): Uint8Array {
  const make = [...text('TestCam'), 0];
  const serial = [...text(SERIAL), 0];
  const exifAt = 8 + 30 + make.length;
  const tiff = [
    ...text('MM'), ...be16(42), ...be32(8),
    ...be16(2),
    ...be16(0x010f), ...be16(2), ...be32(make.length), ...be32(8 + 30),
    ...be16(0x8769), ...be16(4), ...be32(1), ...be32(exifAt),
    ...be32(0),
    ...make,
    ...be16(1),
    ...be16(0xa431), ...be16(2), ...be32(serial.length), ...be32(exifAt + 18),
    ...be32(0),
    ...serial,
  ];
  const app1 = [...text('Exif\0\0'), ...tiff];
  return Uint8Array.from([
    0xff, 0xd8,
    0xff, 0xe1, ...be16(app1.length + 2), ...app1,
    0xff, 0xdb, ...be16(67), 0, ...new Array<number>(64).fill(16),
    0xff, 0xc0, ...be16(11), 8, 0, 8, 0, 8, 1, 1, 0x11, 0,
    0xff, 0xda, ...be16(8), 1, 1, 0, 0, 63, 0,
    0x12, 0x34, 0xff, 0xd9,
  ]);
}

const holds = (haystack: Uint8Array, needle: string): boolean => Buffer.from(haystack).includes(Buffer.from(needle, 'latin1'));

let workspace = '';
let containerPath = '';
let sessions: VaultSessionManager;
let argon2id: Argon2idFn;

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'image-metadata-'));
  containerPath = join(workspace, 'container');
  writeFileSync(containerPath, createContainer(randomBytes, { regionBytes: 512 * 1024, tailBytes: 41 }).bytes);
  argon2id = await loadArgon2id();
  await createVault({ path: containerPath, slot: 0, password: utf8(PASSWORD), argon2id, randomBytes });
  sessions = new VaultSessionManager(argon2id);
}, 300_000);

afterAll(async () => {
  if (sessions !== undefined) await sessions.lock();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

async function callRoute(handle: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
  const found = buildRoutes(sessions).match(method, path);
  if (found === null) throw new Error(`no route for ${method} ${path}`);
  const reply = await found.route.handler({
    method,
    path,
    params: found.params,
    query: new URLSearchParams(),
    headers: { 'x-wrenmi-session': handle },
    body,
  });
  return { status: reply.status, body: reply.body };
}

describe.skipIf(!addonBuilt)("a stored picture's details", () => {
  it('reads them, changes one, removes another, and the vault holds only the result', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const repo = sessions.require(handle);
      const blobs = sessions.requireBlobs(handle);
      const stored = blobs.put(photograph(), 'image/jpeg', 'as-supplied');
      blobs.rename(stored.blobId, 'Harbour');
      const docId = repo.create({ title: 'Harbour', bodyState: encodeState(documentWithText('body')), tags: [] });
      blobs.link(docId, stored.blobId);
      const first = Buffer.from(stored.blobId).toString('hex');

      const read = (await callRoute(handle, 'GET', `/attachments/${first}/metadata`)).body as ImageMetadataResponse;
      expect(read.readable).toBe(true);
      expect(read.details.map((d) => d.label)).toEqual(['Camera maker', 'Camera serial number']);

      const edited = (await callRoute(handle, 'POST', `/attachments/${first}/metadata`, { id: 'exif:0:271', value: 'Renamed Cam' }))
        .body as ChangeImageMetadataResponse;
      expect(edited.outcome).toBe('changed');
      expect(edited.now).not.toBe(first);
      expect(edited.entriesChanged).toBe(1);
      expect(edited.details.find((d) => d.id === 'exif:0:271')?.value).toBe('Renamed Cam');
      expect(blobs.get(stored.blobId), 'the old file is still in the vault').toBeNull();
      expect(blobs.nameOf(Buffer.from(edited.now, 'hex'))).toBe('Harbour');

      const removed = (await callRoute(handle, 'POST', `/attachments/${edited.now}/metadata`, { id: 'exif:exif:42033', remove: true }))
        .body as ChangeImageMetadataResponse;
      expect(removed.outcome).toBe('changed');
      const held = blobs.get(Buffer.from(removed.now, 'hex'))!;
      expect(holds(held.bytes, SERIAL), 'the serial number is still in the stored bytes').toBe(false);
      expect(holds(held.bytes, 'Renamed Cam')).toBe(true);
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('refuses a bad value without touching the file', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const blobs = sessions.requireBlobs(handle);
      const stored = blobs.put(photograph(), 'image/jpeg', 'as-supplied');
      const id = Buffer.from(stored.blobId).toString('hex');
      const reply = (await callRoute(handle, 'POST', `/attachments/${id}/metadata`, { id: 'exif:0:9999', remove: true }))
        .body as ChangeImageMetadataResponse;
      expect(reply.outcome).toBe('not-found');
      expect(reply.now).toBe(id);
      expect(blobs.get(stored.blobId)).not.toBeNull();
    } finally {
      await sessions.lock();
    }
  }, 300_000);
});
