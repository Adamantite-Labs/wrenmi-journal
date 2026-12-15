import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { documentFrom, encodeState, jsonSink, markdown, utf8, type Argon2idFn } from '@wrenmi/core';
import { collectPayload } from '@wrenmi/db';
import type {
  EntryDetail,
  AttachmentAbout,
  CreateAttachmentResponse,
  RenameAttachmentResponse,
  ScrubAttachmentsResponse,
  StoredAttachmentsResponse,
} from '@wrenmi/api-contract';

import { parseJournal } from './import-source.js';
import { buildRoutes } from './routes.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const PASSWORD = 'attachment-names-test-vault';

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

let workspace = '';
let containerPath = '';
let sessions: VaultSessionManager;
let argon2id: Argon2idFn;

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'attachment-names-'));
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
  const [pathname = path, search = ''] = path.split('?');
  const found = router.match(method, pathname);
  if (found === null) throw new Error(`no route for ${method} ${path}`);
  const reply = await found.route.handler({
    method,
    path: pathname,
    params: found.params,
    query: new URLSearchParams(search),
    headers: { 'x-wrenmi-session': handle },
    body,
  });
  return { status: reply.status, body: reply.body };
}

const hexOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

describe.skipIf(!addonBuilt)('a name per file', () => {
  it('is set on the way in, read without the bytes, and renamed everywhere', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const made = (
        await callRoute(handle, 'POST', '/attachments', {
          mediaType: 'application/pdf',
          data: Buffer.from(concat(ascii('%PDF-1.7\n'), randomBytes(64))).toString('base64'),
          storedAs: 'as-supplied',
          name: 'Receipt March.pdf',
        })
      ).body as CreateAttachmentResponse;
      const about = async () =>
        ((await callRoute(handle, 'GET', `/attachments/${made.blobId}/about`)).body as AttachmentAbout).name;
      const listed = async () =>
        ((await callRoute(handle, 'GET', '/attachments')).body as StoredAttachmentsResponse).attachments.find(
          (a) => a.blobId === made.blobId,
        )?.name;

      expect(await about()).toBe('Receipt March.pdf');
      expect(await listed()).toBe('Receipt March.pdf');

      const renamed = await callRoute(handle, 'PUT', `/attachments/${made.blobId}/name`, { name: '  Tax 2026  ' });
      expect((renamed.body as RenameAttachmentResponse).name).toBe('Tax 2026');
      expect(await about()).toBe('Tax 2026');
      expect(await listed()).toBe('Tax 2026');

      await callRoute(handle, 'PUT', `/attachments/${made.blobId}/name`, { name: null });
      expect(await about()).toBeNull();

      await expect(
        callRoute(handle, 'PUT', `/attachments/${'0'.repeat(32)}/name`, { name: 'nobody' }),
      ).rejects.toMatchObject({ status: 404 });
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('keeps its name through a scrub, which makes it a different file', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const blobs = sessions.requireBlobs(handle);
      const stored = blobs.put(concat(photograph(), bytes(9, 9)), 'image/jpeg', 'as-supplied', 'The harbour');
      const scrubbed = (await callRoute(handle, 'POST', '/attachments/scrub', { blobIds: [hexOf(stored.blobId)] }))
        .body as ScrubAttachmentsResponse;
      const now = scrubbed.files[0]!.now;
      expect(now).not.toBe(hexOf(stored.blobId));
      expect(blobs.nameOf(Buffer.from(now, 'hex'))).toBe('The harbour');
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('renames and deletes a tag on an entry’s notes with the entry’s own, without touching Last edited', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const repo = sessions.require(handle);
      const made = markdown.markdownToState('Rome.[^1]\n\n[^1]: The night train.\n', { footnotes: true, noteId: () => 'abcdefabcdef' }, 1);
      const doc = documentFrom(made.state);
      doc.getMap(markdown.NOTES_MAP).set('abcdefabcdef', { ...(doc.getMap(markdown.NOTES_MAP).get('abcdefabcdef') as object), tags: ['travel'] });
      doc.getMap('entry').set(markdown.NOTE_TAGS_KEY, ['travel']);
      const docId = repo.create({ title: 'Noted', bodyState: encodeState(doc), tags: ['travel', 'maps'] });
      const before = repo.get(docId)!.updatedAt;
      const noteTags = (): unknown => markdown.notesOf(repo.get(docId)!.bodyState)[0]?.tags;
      const recorded = (): unknown => documentFrom(repo.get(docId)!.bodyState).getMap('entry').get(markdown.NOTE_TAGS_KEY);

      await callRoute(handle, 'POST', '/entries/tags/rename', { from: 'travel', to: 'journeys' });
      expect([...repo.get(docId)!.tags].sort()).toEqual(['journeys', 'maps']);
      expect(noteTags()).toEqual(['journeys']);
      expect(recorded()).toEqual(['journeys']);

      await callRoute(handle, 'POST', '/entries/tags/delete', { tag: 'journeys' });
      expect(repo.get(docId)!.tags).toEqual(['maps']);
      expect(noteTags()).toBeUndefined();
      expect(recorded()).toBeUndefined();
      expect(markdown.stateToMarkdown(repo.get(docId)!.bodyState).markdown).toBe('Rome.[^1]\n\n[^1]: The night train.\n');
      expect(repo.get(docId)!.updatedAt).toBe(before);

      type Found = { hits: { title: string; snippet: string; inNote?: boolean }[] };
      const byNote = (await callRoute(handle, 'GET', '/entries/search?q=train')).body as Found;
      const noted = byNote.hits.find((hit) => hit.title === 'Noted');
      expect(noted?.inNote).toBe(true);
      expect(noted?.snippet).toBe('The night \uE000train\uE001.');
      const byWriting = (await callRoute(handle, 'GET', '/entries/search?q=Rome')).body as Found;
      expect(byWriting.hits.find((hit) => hit.title === 'Noted')?.inNote).toBeUndefined();
      expect((await sessions.verify(handle)).problems).toEqual([]);
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('names a file stored before names were kept, once, from the entry that shows it', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const blobs = sessions.requireBlobs(handle);
      const stored = blobs.put(concat(bareJpeg(), bytes(4, 4, 4)), 'image/jpeg', 'as-supplied');
      expect(blobs.nameOf(stored.blobId)).toBeNull();
      const docId = sessions.require(handle).create({
        title: 'An older entry',
        bodyState: markdown.markdownToState(`![a cat on the wall](wrenmi:${hexOf(stored.blobId)})\n`).state,
        tags: [],
      });
      blobs.link(docId, stored.blobId);

      const listing = (await callRoute(handle, 'GET', '/attachments')).body as StoredAttachmentsResponse;
      expect(listing.attachments.find((a) => a.blobId === hexOf(stored.blobId))?.name).toBe('a cat on the wall');
      expect(blobs.nameOf(stored.blobId)).toBe('a cat on the wall');
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('travels in a Wrenmi Journal export, and is read back on import', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const blobs = sessions.requireBlobs(handle);
      const stored = blobs.put(concat(bareJpeg(), bytes(5, 5, 5)), 'image/jpeg', 'as-supplied', 'Kept across');
      blobs.setDetails(stored.blobId, { description: 'Said', tags: ['kept'], source: { kind: 'web', address: 'https://news.example/a', savedAt: 5 } });
      const payload = collectPayload(sessions.require(handle), blobs, () => Date.now(), null);
      const journal = parseJournal(jsonSink(payload)[0]!.bytes);
      const carried = journal.attachments.find((a) => a.id === hexOf(stored.blobId));
      expect(carried?.name).toBe('Kept across');
      expect(carried?.details).toEqual({ description: 'Said', tags: ['kept'], source: { kind: 'web', address: 'https://news.example/a', savedAt: 5 } });
    } finally {
      await sessions.lock();
    }
  }, 300_000);
});

describe.skipIf(!addonBuilt)('what is said about a file, and where it came from', () => {
  it('is described and tagged by the file, field by field, and the web address kept from the way in', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const made = (
        await callRoute(handle, 'POST', '/attachments', {
          mediaType: 'application/pdf',
          data: Buffer.from(concat(ascii('%PDF-1.7\n'), randomBytes(48))).toString('base64'),
          name: 'Rivers of the north.pdf',
          source: { kind: 'web', address: 'https://news.example/rivers' },
        })
      ).body as CreateAttachmentResponse;
      const about = async () => ((await callRoute(handle, 'GET', `/attachments/${made.blobId}/about`)).body as AttachmentAbout).details;
      expect(await about()).toMatchObject({ description: null, tags: [], source: { kind: 'web', address: 'https://news.example/rivers' } });

      await callRoute(handle, 'PUT', `/attachments/${made.blobId}/details`, { description: '  The third page is the article.  ' });
      const tagged = await callRoute(handle, 'PUT', `/attachments/${made.blobId}/details`, { tags: ['travel', ' travel ', 'maps'] });
      expect(tagged.body).toMatchObject({ description: 'The third page is the article.', tags: ['travel', 'maps'] });
      const listed = ((await callRoute(handle, 'GET', '/attachments')).body as StoredAttachmentsResponse).attachments.find(
        (a) => a.blobId === made.blobId,
      );
      expect(listed?.details?.source?.address).toBe('https://news.example/rivers');

      await callRoute(handle, 'POST', '/entries/tags/rename', { from: 'travel', to: 'journeys' });
      expect((await about())?.tags).toEqual(['journeys', 'maps']);
      await callRoute(handle, 'POST', '/entries/tags/delete', { tag: 'maps' });
      expect((await about())?.tags).toEqual(['journeys']);

      await callRoute(handle, 'PUT', `/attachments/${made.blobId}/details`, { description: '' });
      expect((await about())?.description).toBeNull();

      await expect(callRoute(handle, 'PUT', `/attachments/${'0'.repeat(32)}/details`, { description: 'x' })).rejects.toMatchObject({ status: 404 });
      expect((await sessions.verify(handle)).problems).toEqual([]);
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('goes with the file through a scrub, which makes it a different file', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const blobs = sessions.requireBlobs(handle);
      const stored = blobs.put(concat(photograph(), bytes(7, 7)), 'image/jpeg', 'as-supplied', 'Quay');
      blobs.setDetails(stored.blobId, { description: 'Morning light', tags: ['harbour'] });
      const scrubbed = (await callRoute(handle, 'POST', '/attachments/scrub', { blobIds: [hexOf(stored.blobId)] }))
        .body as ScrubAttachmentsResponse;
      const now = Buffer.from(scrubbed.files[0]!.now, 'hex');
      expect(blobs.detailsOf(now)).toMatchObject({ description: 'Morning light', tags: ['harbour'] });
    } finally {
      await sessions.lock();
    }
  }, 300_000);
});

describe.skipIf(!addonBuilt)('an entry has the tags of the files it shows', () => {
  it('is found by them, lists them, and loses them when the file does', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const blobs = sessions.requireBlobs(handle);
      const file = blobs.put(concat(ascii('%PDF-1.7\n'), randomBytes(40)), 'application/pdf', 'as-supplied', 'Receipt.pdf');
      const id = hexOf(file.blobId);
      const book = (await callRoute(handle, 'POST', '/notebooks', { title: 'Papers', parentId: null })).body as { docId: string };
      const made = (
        await callRoute(handle, 'POST', '/entries', {
          title: 'Tax year',
          notebookId: book.docId,
          bodyState: Buffer.from(markdown.markdownToState(`![Receipt.pdf](wrenmi:file/${id})\n`).state).toString('base64'),
        })
      ).body as { docId: string };
      blobs.link(Buffer.from(made.docId, 'hex'), file.blobId);
      const other = (await callRoute(handle, 'POST', '/entries', { title: 'Unrelated', body: 'x', notebookId: book.docId })).body as { docId: string };

      const withQuery = async (path: string, query: Record<string, string>): Promise<unknown> => {
        const found = buildRoutes(sessions).match('GET', path);
        const reply = await found!.route.handler({
          method: 'GET',
          path,
          params: found!.params,
          query: new URLSearchParams(query),
          headers: { 'x-wrenmi-session': handle },
          body: undefined,
        });
        return reply.body;
      };
      const byTag = async (tag: string) => ((await withQuery('/entries', { tag })) as { entries: { docId: string }[] }).entries.map((e) => e.docId);
      expect(await byTag('receipts')).toEqual([]);

      await callRoute(handle, 'PUT', `/attachments/${id}/details`, { tags: ['receipts'] });
      expect(await byTag('receipts')).toEqual([made.docId]);
      expect(await byTag('receipts')).not.toContain(other.docId);
      expect(((await callRoute(handle, 'GET', '/entries/tags')).body as { tags: string[] }).tags).toContain('receipts');
      const detail = (await callRoute(handle, 'GET', `/entries/${made.docId}`)).body as EntryDetail;
      expect(detail.fileTags).toEqual([{ tag: 'receipts', files: [{ blobId: id, name: 'Receipt.pdf' }] }]);
      expect(detail.tags).toEqual([]);

      const search = async (tag: string) => ((await withQuery('/entries/search', { tag })) as { hits: { docId: string }[] }).hits.map((h) => h.docId);
      expect(await search('receipts')).toEqual([made.docId]);

      await callRoute(handle, 'PUT', `/attachments/${id}/details`, { tags: [] });
      expect(await byTag('receipts')).toEqual([]);
      expect(await search('receipts')).toEqual([]);
    } finally {
      await sessions.lock();
    }
  }, 300_000);
});

