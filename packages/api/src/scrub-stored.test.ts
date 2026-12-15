import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { encodeState, documentWithText, utf8, type Argon2idFn } from '@wrenmi/core';
import type { AttachmentResponse, ReplaceAttachmentResponse, ScrubAttachmentsResponse, StoredAttachmentsResponse } from '@wrenmi/api-contract';

import { buildRoutes } from './routes.js';
import { writeZip } from './zip.js';
import { readZip } from './zip-read.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const PASSWORD = 'scrub-stored-photographs-test-vault';

const GPS = '51.5007N-0.1246W';
const SERIAL = 'BODY-SERIAL-0000';

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);
const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

function segment(marker: number, payload: Uint8Array): Uint8Array {
  const length = payload.length + 2;
  return concat(bytes(0xff, marker, (length >> 8) & 0xff, length & 0xff), payload);
}

function photograph(): Uint8Array {
  const exif = concat(
    ascii('Exif\0\0'),
    bytes(0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08),
    bytes(0x00, 0x01),
    bytes(0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01),
    bytes(0x00, 0x06, 0x00, 0x00),
    bytes(0x00, 0x00, 0x00, 0x00),
    ascii(`${GPS}\0${SERIAL}\0`),
  );
  return concat(
    bytes(0xff, 0xd8),
    segment(0xe0, concat(ascii('JFIF\0'), bytes(1, 1, 0, 0, 1, 0, 1, 0, 0))),
    segment(0xe1, exif),
    segment(0xe1, ascii(`<x:xmpmeta>${GPS}</x:xmpmeta>`)),
    segment(0xed, concat(ascii('Photoshop 3.0\0'), ascii(SERIAL))),
    segment(0xdb, bytes(0, ...new Array<number>(64).fill(16))),
    segment(0xc0, bytes(8, 0, 8, 0, 8, 1, 1, 0x11, 0)),
    segment(0xda, bytes(1, 1, 0, 0, 63, 0)),
    bytes(0x12, 0x34, 0x56, 0x78, 0xff, 0xd9),
  );
}

function bareJpeg(): Uint8Array {
  return concat(
    bytes(0xff, 0xd8),
    segment(0xdb, bytes(0, ...new Array<number>(64).fill(9))),
    segment(0xc0, bytes(8, 0, 8, 0, 8, 1, 1, 0x11, 0)),
    segment(0xda, bytes(1, 1, 0, 0, 63, 0)),
    bytes(0x11, 0x22, 0x33, 0x44, 0xff, 0xd9),
  );
}

const holds = (haystack: Uint8Array, needle: string): boolean =>
  Buffer.from(haystack).includes(Buffer.from(needle, 'latin1'));

let workspace = '';
let containerPath = '';
let sessions: VaultSessionManager;
let argon2id: Argon2idFn;

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'scrub-stored-'));
  containerPath = join(workspace, 'container');
  writeFileSync(
    containerPath,
    createContainer(randomBytes, { regionBytes: 512 * 1024, tailBytes: 41 }).bytes,
  );
  argon2id = await loadArgon2id();
  await createVault({
    path: containerPath,
    slot: 0,
    password: utf8(PASSWORD),
    argon2id,
    randomBytes,
  });
  sessions = new VaultSessionManager(argon2id);
}, 300_000);

afterAll(async () => {
  if (sessions !== undefined) await sessions.lock();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

async function callRoute(
  handle: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const router = buildRoutes(sessions);
  const found = router.match(method, path);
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

describe.skipIf(!addonBuilt)('scrubbing a photograph already in the vault', () => {
  it('removes the metadata, repoints the entry, and the old bytes are gone', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const repo = sessions.require(handle);
      const blobs = sessions.requireBlobs(handle);

      const original = photograph();
      const stored = blobs.put(original, 'image/jpeg', 'as-supplied');
      const before = blobs.get(stored.blobId)!;
      expect(holds(before.bytes, GPS), 'the fixture carried no GPS to remove').toBe(true);

      const docId = repo.create({
        title: 'A photograph with its provenance',
        bodyState: encodeState(documentWithText('body')),
        tags: [],
      });
      blobs.link(docId, stored.blobId);

      const asHex = Buffer.from(stored.blobId).toString('hex');
      const reply = await callRoute(handle, 'POST', '/attachments/scrub', { blobIds: [asHex] });
      expect(reply.status).toBe(200);
      const result = reply.body as ScrubAttachmentsResponse;

      expect(result.files[0]!.outcome).toBe('scrubbed');
      expect(result.removedBytes).toBeGreaterThan(0);
      expect(result.entriesChanged).toBe(1);

      const now = result.files[0]!.now;
      expect(now).not.toBe(asHex);

      const after = blobs.get(Buffer.from(now, 'hex'))!;
      expect(holds(after.bytes, GPS), 'the GPS string survived the scrub').toBe(false);
      expect(holds(after.bytes, SERIAL), 'the serial survived the scrub').toBe(false);
      expect(blobs.get(stored.blobId), 'the unscrubbed original is still in the vault').toBeNull();

      expect(blobs.referenceCount(stored.blobId)).toBe(0);
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('says nothing-to-remove for a file that was already clean', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const blobs = sessions.requireBlobs(handle);
      const stored = blobs.put(bareJpeg(), 'image/jpeg', 'as-supplied');
      const asHex = Buffer.from(stored.blobId).toString('hex');

      const reply = await callRoute(handle, 'POST', '/attachments/scrub', { blobIds: [asHex] });
      const result = reply.body as ScrubAttachmentsResponse;

      expect(result.files[0]!.outcome).toBe('nothing-to-remove');
      expect(result.files[0]!.now).toBe(asHex);
      expect(blobs.get(stored.blobId)).not.toBeNull();
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('says unrecognised rather than claiming a file it cannot parse is clean', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const blobs = sessions.requireBlobs(handle);
      const stored = blobs.put(randomBytes(2048), 'image/heic', 'as-supplied');
      const asHex = Buffer.from(stored.blobId).toString('hex');

      const reply = await callRoute(handle, 'POST', '/attachments/scrub', { blobIds: [asHex] });
      const result = reply.body as ScrubAttachmentsResponse;

      expect(result.files[0]!.outcome).toBe('unrecognised');
      expect(result.files[0]!.now).toBe(asHex);
      expect(result.removedBytes).toBe(0);
    } finally {
      await sessions.lock();
    }
  }, 300_000);
});

describe.skipIf(!addonBuilt)('a scrub that runs out', () => {
  it('lists a file as having details, then, once scrubbed, as having none — and a second scrub finds nothing', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const blobs = sessions.requireBlobs(handle);
      const stored = blobs.put(photograph(), 'image/jpeg', 'as-supplied');
      const asHex = Buffer.from(stored.blobId).toString('hex');
      const listed = async (id: string) =>
        ((await callRoute(handle, 'GET', '/attachments')).body as StoredAttachmentsResponse).attachments.find(
          (one) => one.blobId === id,
        );

      expect((await listed(asHex))?.metadata).toBe('present');

      const first = (await callRoute(handle, 'POST', '/attachments/scrub', { blobIds: [asHex] }))
        .body as ScrubAttachmentsResponse;
      expect(first.files[0]!.outcome).toBe('scrubbed');
      const now = first.files[0]!.now;
      expect((await listed(now))?.metadata).toBe('clean');

      const second = (await callRoute(handle, 'POST', '/attachments/scrub', { blobIds: [now] }))
        .body as ScrubAttachmentsResponse;
      expect(second.files[0]!.outcome).toBe('nothing-to-remove');
      expect(second.files[0]!.now).toBe(now);
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('tells the picture what it is stored as, so its menu can leave a met preset out', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const stored = sessions.requireBlobs(handle).put(concat(bareJpeg(), bytes(7, 7, 7)), 'image/jpeg', 'maximum');
      const reply = await callRoute(handle, 'GET', `/attachments/${Buffer.from(stored.blobId).toString('hex')}`);
      expect((reply.body as AttachmentResponse).storedAs).toBe('maximum');
    } finally {
      await sessions.lock();
    }
  }, 300_000);
});

describe.skipIf(!addonBuilt)("an office document's details, in the vault", () => {
  it('lists a Word document as having details, scrubs them out, and lists it clean', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      const document = writeZip([
        { path: '[Content_Types].xml', bytes: ascii('<Types/>') },
        { path: 'word/document.xml', bytes: ascii('<w:document>kept</w:document>') },
        { path: 'docProps/core.xml', bytes: ascii(`<cp:coreProperties><dc:creator>${SERIAL}</dc:creator></cp:coreProperties>`) },
      ]);
      const made = (
        await callRoute(handle, 'POST', '/attachments', {
          mediaType: DOCX,
          data: Buffer.from(document).toString('base64'),
          metadataPolicy: 'keep',
          storedAs: 'as-supplied',
        })
      ).body as { blobId: string };
      const listed = async (id: string) =>
        ((await callRoute(handle, 'GET', '/attachments')).body as StoredAttachmentsResponse).attachments.find(
          (a) => a.blobId === id,
        )?.metadata;
      expect(await listed(made.blobId)).toBe('present');

      const result = (await callRoute(handle, 'POST', '/attachments/scrub', { blobIds: [made.blobId] }))
        .body as ScrubAttachmentsResponse;
      expect(result.files[0]!.outcome).toBe('scrubbed');
      const now = result.files[0]!.now;
      const held = sessions.requireBlobs(handle).get(Buffer.from(now, 'hex'))!;
      expect(readZip(held.bytes).some((m) => holds(m.bytes, SERIAL))).toBe(false);
      expect(await listed(now)).toBe('clean');
    } finally {
      await sessions.lock();
    }
  }, 300_000);
});

describe.skipIf(!addonBuilt)('a file put in another one\'s place', () => {
  async function replaced(handle: string, metadataPolicy?: 'keep' | 'remove') {
    const blobs = sessions.requireBlobs(handle);
    const old = blobs.put(concat(bareJpeg(), randomBytes(16)), 'image/jpeg', 'as-supplied');
    const docId = sessions.require(handle).create({
      title: 'A picture about to be replaced',
      bodyState: encodeState(documentWithText('body')),
      tags: [],
    });
    blobs.link(docId, old.blobId);
    const reply = await callRoute(handle, 'POST', '/attachments/replace', {
      blobId: Buffer.from(old.blobId).toString('hex'),
      data: Buffer.from(photograph()).toString('base64'),
      mediaType: 'image/jpeg',
      storedAs: 'as-supplied',
      ...(metadataPolicy === undefined ? {} : { metadataPolicy }),
    });
    expect(reply.status).toBe(200);
    const body = reply.body as ReplaceAttachmentResponse;
    return { body, held: blobs.get(Buffer.from(body.now, 'hex'))! };
  }

  it('takes the position out of a photograph replaced into a journal that removes it', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      sessions.setAttachmentMetadataPolicy(handle, 'remove');
      const { body, held } = await replaced(handle);
      expect(body.metadata?.policy).toBe('remove');
      expect(body.metadata?.scrubbed).toBe(true);
      expect(holds(held.bytes, GPS), 'the replacement kept its position').toBe(false);
      expect(holds(held.bytes, SERIAL), 'the replacement kept its serial').toBe(false);
      expect(body.entriesChanged).toBe(1);
    } finally {
      sessions.setAttachmentMetadataPolicy(handle, 'keep');
      await sessions.lock();
    }
  }, 300_000);

  it('stores a file as what its bytes are, not what it was called', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const blobs = sessions.requireBlobs(handle);
      const old = blobs.put(randomBytes(64), 'application/octet-stream', 'as-supplied');
      const reply = await callRoute(handle, 'POST', '/attachments/replace', {
        blobId: Buffer.from(old.blobId).toString('hex'),
        data: Buffer.from(randomBytes(64)).toString('base64'),
        mediaType: 'application/pdf',
        storedAs: 'as-supplied',
      });
      const now = (reply.body as ReplaceAttachmentResponse).now;
      expect(blobs.describe(Buffer.from(now, 'hex'))?.mediaType).not.toBe('application/pdf');
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('obeys a per-file override, and keeps what it is told to keep', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const removed = await replaced(handle, 'remove');
      expect(holds(removed.held.bytes, GPS)).toBe(false);

      const kept = await replaced(handle, 'keep');
      expect(kept.body.metadata?.policy).toBe('keep');
      expect(holds(kept.held.bytes, GPS), 'keep is as supplied').toBe(true);
    } finally {
      await sessions.lock();
    }
  }, 300_000);
});
