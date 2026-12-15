import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ENTRY_META_FIELD,
  IMPORTED_KEY,
  NO_THUMBNAIL,
  MAIN_AUDIO_KEY,
  THUMBNAIL_KEY,
  ICON,
  ICON_KEY,
  bodyFragment,
  documentFrom,
  documentWithText,
  encodeState,
  markdown,
} from '@wrenmi/core';
import * as Y from 'yjs';
import * as contract from '@wrenmi/api-contract';
import { TagColour } from '@wrenmi/api-contract';
import { MATCH_CLOSE, MATCH_OPEN, TAG_COLOURS } from '@wrenmi/db';

import { SESSION_HEADER, buildRoutes } from './routes.js';
import { startApiServer, type ApiServer } from './server.js';
import { socketPathFor } from './socket.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const PASSWORD = 'a sufficiently long test passphrase';
let server: ApiServer;
let socketPath = '';
let workspace = '';
let containerPath = '';
let session = '';
let notebookId = '';
let sessions: VaultSessionManager | undefined;

interface Reply {
  readonly status: number;
  readonly json: {
    readonly error?: { readonly code: string; readonly message: string };
    readonly session?: string;
    readonly docId?: string;
    readonly title?: string;
    readonly body?: string;
    readonly tags?: string[];
    readonly deletedAt?: number | null;
    readonly status?: string;
    readonly entries?: { title: string; excerpt?: string; thumbnail?: string | null; docId?: string }[];
    readonly [key: string]: unknown;
  };
}

function bodyStateWith(blobIds: readonly string[]): string {
  const doc = documentWithText('a day with a picture in it');
  doc.transact(() => {
    const fragment = bodyFragment(doc);
    for (const id of blobIds) {
      const node = new Y.XmlElement('attachmentImage');
      node.setAttribute('blobId', id);
      fragment.insert(fragment.length, [node]);
    }
  });
  return Buffer.from(encodeState(doc)).toString('base64');
}

function call(method: string, path: string, body?: unknown, handle = session): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
    const headers: Record<string, string> = {};
    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(payload.byteLength);
    }
    if (handle !== '') headers[SESSION_HEADER] = handle;

    const req = request({ socketPath, path: `/api/v1${path}`, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode ?? 0, json: (text === '' ? {} : JSON.parse(text)) as Reply['json'] });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

async function somewhere(): Promise<string> {
  if (notebookId === '') {
    const made = await call('POST', '/notebooks', { title: 'Tests', parentId: null });
    notebookId = made.json.docId ?? '';
  }
  return notebookId;
}

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault } = await import('@wrenmi/container');
  const { loadArgon2id } = await import('@wrenmi/container');

  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'entries-api-'));
  containerPath = join(workspace, 'container');
  socketPath = socketPathFor(`wj-test-entries-${String(process.pid)}`);

  const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
  const created = createContainer(randomBytes, { regionBytes: 512 * 1024 });
  writeFileSync(containerPath, created.bytes);

  const argon2id = await loadArgon2id();
  await createVault({
    path: containerPath,
    slot: 2,
    password: new TextEncoder().encode(PASSWORD),
    argon2id,
    randomBytes,
  });

  sessions = new VaultSessionManager(argon2id);
  server = await startApiServer(buildRoutes(sessions), { socketPath });
}, 300_000);

afterAll(async () => {
  if (server !== undefined) await server.close();
  if (sessions !== undefined) await sessions.lock();

  if (addonBuilt && containerPath !== '') {
    const { acquireContainerLock } = await import('@wrenmi/container');
    const held = acquireContainerLock(containerPath);
    if (held === null) {
      throw new Error(
        'teardown leaked a container handle: the container lock is still held after sessions.lock()',
      );
    }
    held.release();
  }

  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('entries over the API', () => {
  it('reports locked before an unlock, without saying anything else', async () => {
    const res = await call('GET', '/vault/status', undefined, '');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ status: 'locked' });
    expect(Object.keys(res.json)).toEqual(['status']);
  });

  it('refuses every request while locked', async () => {
    const res = await call('GET', '/entries', undefined, '');
    expect(res.status).toBe(401);
    expect(res.json.error?.code).toBe('VAULT_LOCKED');
  });

  it('gives one answer to every bad unlock', async () => {
    const wrongPassword = await call('POST', '/vault/unlock', {
      path: containerPath,
      password: 'not the passphrase',
    }, '');
    const notAContainer = await call('POST', '/vault/unlock', {
      path: join(workspace, 'does-not-exist'),
      password: PASSWORD,
    }, '');

    expect(wrongPassword.status).toBe(401);
    expect(notAContainer.status).toBe(401);
    expect(wrongPassword.json).toEqual(notAContainer.json);
    expect(wrongPassword.json.error?.code).toBe('INVALID_CREDENTIALS');
  }, 300_000);

  it('unlocks and hands back a session handle', async () => {
    const res = await call('POST', '/vault/unlock', { path: containerPath, password: PASSWORD }, '');
    expect(res.status).toBe(200);
    expect(res.json.session).toMatch(/^[0-9a-f]{64}$/);
    session = res.json.session!;

    const status = await call('GET', '/vault/status');
    expect(status.json).toEqual({ status: 'unlocked' });
  }, 300_000);

  it('rejects a request carrying the wrong session handle', async () => {
    const res = await call('GET', '/entries', undefined, 'f'.repeat(64));
    expect(res.status).toBe(401);
    expect(res.json.error?.code).toBe('VAULT_LOCKED');
  });

  it('creates, reads and lists an entry', async () => {
    const created = await call('POST', '/entries', {
      notebookId: await somewhere(),
      title: 'A day in the mountains',
      body: 'It rained the whole way up.',
      tags: ['travel', 'weather'],
    });
    expect(created.status).toBe(201);
    const docId = created.json.docId!;
    expect(docId).toMatch(/^[0-9a-f]{32}$/);

    const got = await call('GET', `/entries/${docId}`);
    expect(got.status).toBe(200);
    expect(got.json.title).toBe('A day in the mountains');
    expect(got.json.body).toBe('It rained the whole way up.');
    expect([...(got.json.tags ?? [])].sort()).toEqual(['travel', 'weather']);
    expect(got.json.deletedAt).toBeNull();

    const listed = await call('GET', '/entries');
    expect(listed.json.entries!.map((e) => e.title)).toContain(
      'A day in the mountains',
    );
  });

  it('edits an entry and returns the new state', async () => {
    const created = await call('POST', '/entries', { notebookId: await somewhere(), title: 'draft', body: 'x' });
    const docId = created.json.docId!;

    const patched = await call('PATCH', `/entries/${docId}`, { title: 'final', tags: ['done'] });
    expect(patched.status).toBe(200);
    expect(patched.json.title).toBe('final');
    expect(patched.json.body).toBe('x');
    expect(patched.json.tags).toEqual(['done']);
  });

  it('trashes and restores', async () => {
    const created = await call('POST', '/entries', { notebookId: await somewhere(), title: 'temporary', body: 'x' });
    const docId = created.json.docId!;

    expect((await call('DELETE', `/entries/${docId}`)).status).toBe(204);
    const listed = await call('GET', '/entries');
    expect(listed.json.entries!.map((e) => e.title)).not.toContain('temporary');

    const got = await call('GET', `/entries/${docId}`);
    expect(got.status).toBe(200);
    expect(got.json.deletedAt).not.toBeNull();

    expect((await call('POST', `/entries/${docId}/restore`)).status).toBe(204);
    const after = await call('GET', '/entries');
    expect(after.json.entries!.map((e) => e.title)).toContain('temporary');
  });

  it('destroys an entry, its tags and its attachments on a permanent delete', async () => {
    const file = Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 91) % 256));
    const created = await call('POST', '/entries', {
      notebookId: await somewhere(),
      title: 'for the shredder',
      body: 'x',
      tags: ['private'],
    });
    const docId = created.json.docId!;
    const stored = await call('POST', '/attachments', {
      mediaType: 'image/png',
      data: file.toString('base64'),
    });
    const blobId = stored.json.blobId as string;

    expect((await call('PATCH', `/entries/${docId}`, { bodyState: bodyStateWith([blobId]) })).status).toBe(200);

    expect((await call('DELETE', `/entries/${docId}?permanent=true`)).status).toBe(204);

    expect((await call('GET', '/entries')).json.entries!.map((e) => e.title)).not.toContain(
      'for the shredder',
    );
    expect(
      (await call('GET', '/entries?deleted=true')).json.entries!.map((e) => e.title),
    ).not.toContain('for the shredder');
    expect((await call('GET', `/entries/${docId}`)).status).toBe(404);
    expect((await call('POST', `/entries/${docId}/restore`)).status).toBe(404);
    expect((await call('PATCH', `/entries/${docId}`, { title: 'back' })).status).toBe(404);
    const searched = await call('GET', '/entries/search?q=shredder');
    expect(searched.json.hits).toEqual([]);

    expect((await call('GET', `/attachments/${blobId}`)).status).toBe(404);
  });

  it('trashes rather than destroys unless permanent is asked for', async () => {
    const created = await call('POST', '/entries', { notebookId: await somewhere(), title: 'still here', body: 'x' });
    const docId = created.json.docId!;

    expect((await call('DELETE', `/entries/${docId}?permanent=yes`)).status).toBe(204);
    const got = await call('GET', `/entries/${docId}`);
    expect(got.status).toBe(200);
    expect(got.json.title).toBe('still here');
    expect((await call('POST', `/entries/${docId}/restore`)).status).toBe(204);
  });

  it('filters by tag', async () => {
    await call('POST', '/entries', { notebookId: await somewhere(), title: 'tagged one', body: 'x', tags: ['Ledger'] });
    const filtered = await call('GET', '/entries?tag=ledger');
    expect(filtered.json.entries!.map((e) => e.title)).toEqual(['tagged one']);
  });

  it('lists the vault\'s tags, not the current page\'s', async () => {
    await call('POST', '/entries', { notebookId: await somewhere(), title: 'tag list one', body: 'x', tags: ['alpha'] });
    await call('POST', '/entries', { notebookId: await somewhere(), title: 'tag list two', body: 'x', tags: ['omega'] });

    const all = (await call('GET', '/entries/tags')).json.tags as string[];
    expect(all).toContain('alpha');
    expect(all).toContain('omega');

    const filtered = await call('GET', '/entries?tag=alpha');
    expect(filtered.json.entries!.map((e) => e.title)).toEqual(['tag list one']);
    expect((await call('GET', '/entries/tags')).json.tags).toEqual(all);
  });

  it('routes /entries/tags before /entries/:docId', async () => {
    const res = await call('GET', '/entries/tags');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.json.tags)).toBe(true);
  });

  it('404s a document id that does not exist, and 400s one that is malformed', async () => {
    expect((await call('GET', `/entries/${'ab'.repeat(16)}`)).status).toBe(404);
    const malformed = await call('GET', '/entries/not-hex');
    expect(malformed.status).toBe(400);
    expect(malformed.json.error?.code).toBe('INVALID_REQUEST');
  });

  it('rejects a body that does not match the contract, without quoting it', async () => {
    const res = await call('POST', '/entries', { notebookId: await somewhere(), title: 42 });
    expect(res.status).toBe(400);
    expect(res.json.error?.code).toBe('INVALID_REQUEST');
    expect(JSON.stringify(res.json)).not.toContain('42');
  });

  it('searches, ranked and with a snippet', async () => {
    await call('POST', '/entries', {
      notebookId: await somewhere(),
      title: 'Ascent',
      body: 'The wind on the ridge was extraordinary.',
      tags: [],
    });
    const found = await call('GET', '/entries/search?q=extraordinary');
    expect(found.status).toBe(200);
    const hits = found.json.hits as { title: string; snippet: string; score: number }[];
    expect(hits.map((h) => h.title)).toContain('Ascent');
    expect(hits[0]!.snippet).toContain(`${contract.MATCH_OPEN}extraordinary${contract.MATCH_CLOSE}`);
  });

  it('routes /entries/search before /entries/:docId', async () => {
    const found = await call('GET', '/entries/search?q=Ascent');
    expect(found.status).toBe(200);
    expect(found.json.error).toBeUndefined();
  });

  it('marks matches with the characters the contract names', () => {
    expect([MATCH_OPEN, MATCH_CLOSE]).toEqual([contract.MATCH_OPEN, contract.MATCH_CLOSE]);
  });

  it('narrows a search by notebook, tag, date and pictures, and pages it with a total', async () => {
    const book = await call('POST', '/notebooks', { title: 'Filtered', parentId: null });
    const into = book.json.docId!;
    for (const [title, tags] of [['Swim one', ['swim']], ['Swim two', ['swim', 'cold']], ['Swim three', []]] as const) {
      await call('POST', '/entries', { notebookId: into, title, body: 'lengths in the lido', tags: [...tags] });
    }
    const inBook = await call('GET', `/entries/search?q=lido&notebook=${into}`);
    expect(inBook.json.total).toBe(3);

    const tagged = await call('GET', `/entries/search?notebook=${into}&tag=swim&tag=cold`);
    expect((tagged.json.hits as { title: string }[]).map((h) => h.title)).toEqual(['Swim two']);

    const paged = await call('GET', `/entries/search?notebook=${into}&limit=2&offset=2`);
    expect(paged.json.total).toBe(3);
    expect(paged.json.hits).toHaveLength(1);

    const future = await call('GET', `/entries/search?notebook=${into}&from=${String(Date.now() + 86_400_000)}`);
    expect(future.json.total).toBe(0);
    const edited = await call('GET', `/entries/search?notebook=${into}&dateField=updated&to=${String(Date.now() + 60_000)}`);
    expect(edited.json.total).toBe(3);

    const none = await call('GET', `/entries/search?notebook=${into}&attachment=picture`);
    expect(none.json.total).toBe(0);

    const upload = async (mediaType: string) =>
      (await call('POST', '/attachments', { mediaType, data: Buffer.from(`${mediaType} bytes`).toString('base64') })).json
        .blobId as string;
    const picture = await upload('image/png');
    const notes = await upload('text/plain');
    expect([picture, notes]).toEqual([expect.stringMatching(/^[0-9a-f]{32}$/), expect.stringMatching(/^[0-9a-f]{32}$/)]);
    const entries = (await call('GET', `/entries/search?notebook=${into}&limit=3`)).json.hits as { docId: string; title: string }[];
    await call('PATCH', `/entries/${entries[0]!.docId}`, { bodyState: bodyStateWith([picture]) });
    expect((await call('PATCH', `/entries/${entries[1]!.docId}`, { bodyState: bodyStateWith([notes]) })).status).toBe(200);
    const pictured = await call('GET', `/entries/search?notebook=${into}&attachment=picture`);
    expect((pictured.json.hits as { title: string }[]).map((h) => h.title)).toEqual([entries[0]!.title]);
  });

  it('refuses a malformed filter at the contract', async () => {
    for (const bad of ['notebook=nothex', 'from=soon', 'dateField=birthday', 'offset=-1', 'attachment=video']) {
      const res = await call('GET', `/entries/search?q=x&${bad}`);
      expect(res.status, bad).toBe(400);
    }
  });

  it('rejects an empty search query at the contract', async () => {
    const empty = await call('GET', '/entries/search?q=');
    expect(empty.status).toBe(400);
    expect(empty.json.error?.code).toBe('INVALID_REQUEST');
  });

  it('says which files a delete forever would take with an entry, and takes exactly those', async () => {
    const upload = async (text: string) =>
      (await call('POST', '/attachments', { mediaType: 'image/png', data: Buffer.from(text).toString('base64') })).json.blobId as string;
    const only = await upload('a picture only one entry shows');
    const shared = await upload('a picture two entries show');
    const write = async (title: string, ids: readonly string[]) => {
      const docId = (await call('POST', '/entries', { notebookId: await somewhere(), title, body: '' })).json.docId!;
      const body = markdown.markdownToState(`Words.\n\n${ids.map((id) => `![](wrenmi:${id})`).join('\n\n')}\n`).state;
      await call('PATCH', `/entries/${docId}`, { bodyState: Buffer.from(body).toString('base64') });
      return docId;
    };
    const going = await write('Going, with pictures', [only, shared]);
    await write('Staying, with one', [shared]);
    await call('DELETE', `/entries/${going}`);

    const weight = (await call('GET', `/entries/trash/usage?entry=${going}`)).json as unknown as contract.TrashUsage;
    expect(weight).toMatchObject({ count: 1, files: 1, keptFiles: 1, fileBytes: 'a picture only one entry shows'.length });

    await call('DELETE', `/entries/${going}?permanent=true`);
    expect((await call('GET', `/attachments/${only}`)).status).toBe(404);
    expect((await call('GET', `/attachments/${shared}`)).status).toBe(200);
  });

  it('lets go of a picture whose line an edit in the Markdown view took out', async () => {
    const blobId = (await call('POST', '/attachments', { mediaType: 'image/png', data: Buffer.from('a png').toString('base64') })).json
      .blobId as string;
    const made = await call('POST', '/entries', { notebookId: await somewhere(), title: 'Markdown picture', body: '' });
    const docId = made.json.docId!;
    const withPicture = markdown.markdownToState(`Words.\n\n![](wrenmi:${blobId})\n`).state;
    await call('PATCH', `/entries/${docId}`, { bodyState: Buffer.from(withPicture).toString('base64') });
    expect((await call('GET', `/attachments/${blobId}`)).status).toBe(200);

    expect((await call('PUT', `/entries/${docId}/markdown`, { markdown: 'Words.\n' })).status).toBe(200);
    expect((await call('GET', `/attachments/${blobId}`)).status).toBe(404);
  });

  it('indexes a body sent as document state, not only one sent as text', async () => {
    const { documentWithText, encodeState } = await import('@wrenmi/core');
    const made = await call('POST', '/entries', { notebookId: await somewhere(), title: 'State body', body: '' });
    const docId = made.json.docId!;

    const state = encodeState(documentWithText('quokka on the ridge'));
    const patched = await call('PATCH', `/entries/${docId}`, {
      bodyState: Buffer.from(state).toString('base64'),
    });
    expect(patched.status).toBe(200);
    expect(patched.json.body).toContain('quokka');

    const found = await call('GET', '/entries/search?q=quokka');
    expect((found.json.hits as { title: string }[]).map((h) => h.title)).toContain('State body');
  });

  it('lists the trash separately from the journal', async () => {
    const made = await call('POST', '/entries', { notebookId: await somewhere(), title: 'Discarded', body: 'x' });
    await call('DELETE', `/entries/${made.json.docId!}`);

    const journal = await call('GET', '/entries');
    const trash = await call('GET', '/entries?deleted=true');
    expect(journal.json.entries!.map((e) => e.title)).not.toContain('Discarded');
    expect(trash.json.entries!.map((e) => e.title)).toContain('Discarded');

    await call('POST', `/entries/${made.json.docId!}/restore`);
    expect((await call('GET', '/entries')).json.entries!.map((e) => e.title)).toContain('Discarded');
    expect((await call('GET', '/entries?deleted=true')).json.entries!.map((e) => e.title)).not.toContain('Discarded');
  });

  it('stores and reads back an attachment, deduplicating by content', async () => {
    const file = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 37) % 256));
    const b64 = file.toString('base64');

    const first = await call('POST', '/attachments', { mediaType: 'image/png', data: b64 });
    expect(first.status).toBe(201);
    const blobId = first.json.blobId as string;
    expect(blobId).toMatch(/^[0-9a-f]{32}$/);

    const second = await call('POST', '/attachments', { mediaType: 'image/png', data: b64 });
    expect(second.json.blobId).toBe(blobId);

    const read = await call('GET', `/attachments/${blobId}`);
    expect(read.status).toBe(200);
    expect(read.json.mediaType).toBe('image/png');
    expect(Buffer.from(read.json.data as string, 'base64').equals(file)).toBe(true);
  });

  it('keeps a photograph the save that raced its upload did not mention', async () => {
    const file = Buffer.from(Array.from({ length: 6000 }, (_, i) => (i * 53) % 256));
    const created = await call('POST', '/entries', { notebookId: await somewhere(), title: 'a day with a picture', body: '' });
    const docId = created.json.docId!;

    const stored = await call('POST', '/attachments', {
      mediaType: 'image/png',
      data: file.toString('base64'),
      docId,
    });
    expect(stored.status).toBe(201);
    const blobId = stored.json.blobId as string;

    const raced = await call('PATCH', `/entries/${docId}`, {
      bodyState: bodyStateWith([]),
    });
    expect(raced.status).toBe(200);

    expect((await call('GET', `/attachments/${blobId}`)).status).toBe(200);

    const settled = await call('PATCH', `/entries/${docId}`, {
      bodyState: bodyStateWith([blobId]),
    });
    expect(settled.status).toBe(200);
    expect((await call('GET', `/attachments/${blobId}`)).status).toBe(200);

    expect((await call('PATCH', `/entries/${docId}`, { bodyState: bodyStateWith([]) })).status).toBe(200);
    expect((await call('GET', `/attachments/${blobId}`)).status).toBe(404);
  });

  it('404s an attachment that is not there and 400s a malformed id', async () => {
    expect((await call('GET', `/attachments/${'ab'.repeat(16)}`)).status).toBe(404);
    expect((await call('GET', '/attachments/not-hex')).status).toBe(400);
  });

  it('rejects a media type that is not one', async () => {
    const bad = await call('POST', '/attachments', {
      mediaType: 'javascript:alert(1)',
      data: Buffer.from('x').toString('base64'),
    });
    expect(bad.status).toBe(400);
    expect(bad.json.error?.code).toBe('INVALID_REQUEST');
  });

  it('refuses attachments while locked', async () => {
    const res = await call('GET', `/attachments/${'ab'.repeat(16)}`, undefined, 'f'.repeat(64));
    expect(res.status).toBe(401);
    expect(res.json.error?.code).toBe('VAULT_LOCKED');
  });

  it('locks, and everything is refused again', async () => {
    expect((await call('POST', '/vault/lock')).status).toBe(204);
    expect((await call('GET', '/vault/status', undefined, '')).json).toEqual({ status: 'locked' });
    const res = await call('GET', '/entries');
    expect(res.status).toBe(401);
    expect(res.json.error?.code).toBe('VAULT_LOCKED');
  });

  it('kept the data across the lock', async () => {
    const res = await call('POST', '/vault/unlock', { path: containerPath, password: PASSWORD }, '');
    session = res.json.session!;
    const listed = await call('GET', '/entries');
    expect(listed.json.entries!.map((e) => e.title)).toContain(
      'A day in the mountains',
    );
  }, 300_000);

  it('answers usage for the mounted vault and names no slot', async () => {
    const unlocked = await call('POST', '/vault/unlock', {
      path: containerPath,
      password: PASSWORD,
    });
    expect(unlocked.status).toBe(200);
    const handle = unlocked.json.session ?? '';

    const res = await call('GET', '/vault/usage', undefined, handle);
    expect(res.status).toBe(200);
    expect(Object.keys(res.json).sort()).toEqual([
      'current',
      'fraction',
      'full',
      'headroomBytes',
      'headroomTextEntries',
      'maxAttachmentBytes',
      'nextSize',
      'reclaimableBytes',
      'regionBytes',
      'sizeOptions',
      'usedBytes',
      'warn',
    ]);
    for (const option of res.json['sizeOptions'] as object[]) {
      expect(Object.keys(option).sort()).toEqual([
        'nominalBytes',
        'perVaultBytes',
        'photographsDownscaled',
        'photographsOriginal',
        'textEntries',
      ]);
    }
    expect(Object.keys(res.json['nextSize'] as object).sort()).toEqual([
      'nominalBytes',
      'perVaultBytes',
      'textEntries',
    ]);
    expect(JSON.stringify(res.json)).not.toContain('slot');

    await call('POST', '/vault/lock', undefined, handle);
  }, 300_000);
});

describe.skipIf(!addonBuilt)('an entry’s own dates', () => {
  beforeAll(async () => {
    const unlocked = await call('POST', '/vault/unlock', {
      path: containerPath,
      password: PASSWORD,
    });
    session = unlocked.json.session ?? '';
    notebookId = '';
  }, 300_000);

  const MADE = Date.UTC(1994, 5, 7, 20, 30, 0);
  const EDITED = Date.UTC(1994, 5, 8, 9, 5, 0);

  async function anEntry(): Promise<string> {
    const made = await call('POST', '/entries', {
      notebookId: await somewhere(),
      title: 'A diary written up late',
      body: 'from the notebook',
      tags: [],
    });
    return made.json.docId!;
  }

  it('sets both, and the vault keeps them', async () => {
    const docId = await anEntry();
    const set = await call('PUT', `/entries/${docId}/dates`, {
      createdAt: MADE,
      updatedAt: EDITED,
    });
    expect(set.status).toBe(200);
    expect(set.json['createdAt']).toBe(MADE);
    expect(set.json['updatedAt']).toBe(EDITED);

    const read = await call('GET', `/entries/${docId}`);
    expect(read.json['createdAt']).toBe(MADE);
    expect(read.json['updatedAt']).toBe(EDITED);
    expect(read.json.title).toBe('A diary written up late');
    expect(read.json.body).toContain('from the notebook');
  });

  it('takes either date alone, leaving the other where it was', async () => {
    const docId = await anEntry();
    const before = await call('GET', `/entries/${docId}`);

    const set = await call('PUT', `/entries/${docId}/dates`, { createdAt: MADE });
    expect(set.status).toBe(200);
    expect(set.json['createdAt']).toBe(MADE);
    expect(set.json['updatedAt']).toBe(before.json['updatedAt']);
  });

  it('refuses a pair where the entry was edited before it was created', async () => {
    const docId = await anEntry();
    const res = await call('PUT', `/entries/${docId}/dates`, {
      createdAt: EDITED,
      updatedAt: MADE,
    });
    expect(res.status).toBe(400);
    expect(res.json.error?.code).toBe('INVALID_REQUEST');

    const read = await call('GET', `/entries/${docId}`);
    expect(read.json['createdAt']).not.toBe(EDITED);
  });

  it('gives an entry’s headings anchors for a link to one, touching neither date', async () => {
    const docId = await anEntry();
    const written = await call('PUT', `/entries/${docId}/markdown`, { markdown: '# Lisbon\n\nFirst.\n\n## Day 2\n\nSecond.\n' });
    expect(written.status).toBe(200);
    await call('PUT', `/entries/${docId}/dates`, { createdAt: MADE, updatedAt: EDITED });

    const unread = await call('GET', `/entries/${docId}/sections`);
    expect(unread.json['sections']).toEqual([
      { anchor: null, level: 1, text: 'Lisbon' },
      { anchor: null, level: 2, text: 'Day 2' },
    ]);

    const stamped = await call('POST', `/entries/${docId}/sections`);
    expect(stamped.status).toBe(200);
    const sections = stamped.json['sections'] as { anchor: string | null }[];
    expect(sections.every((section) => section.anchor !== null && /^[0-9a-f]{12}$/.test(section.anchor))).toBe(true);

    const read = await call('GET', `/entries/${docId}`);
    expect(read.json['createdAt']).toBe(MADE);
    expect(read.json['updatedAt']).toBe(EDITED);
    expect((await call('POST', `/entries/${docId}/sections`)).json['sections']).toEqual(sections);
    expect((await call('GET', `/entries/${docId}/sections`)).json['sections']).toEqual(sections);
  });

  it('checks the order against the merged pair, not against the body', async () => {
    const docId = await anEntry();
    await call('PUT', `/entries/${docId}/dates`, { createdAt: MADE, updatedAt: EDITED });

    const res = await call('PUT', `/entries/${docId}/dates`, { createdAt: Date.now() });
    expect(res.status).toBe(400);
    expect((await call('GET', `/entries/${docId}`)).json['createdAt']).toBe(MADE);
  });

  it('refuses a body with no dates in it, rather than answering 200', async () => {
    const docId = await anEntry();
    const res = await call('PUT', `/entries/${docId}/dates`, {});
    expect(res.status).toBe(400);
    expect(res.json.error?.code).toBe('INVALID_REQUEST');
  });

  it('404s an entry that is not there', async () => {
    const res = await call('PUT', `/entries/${'ab'.repeat(16)}/dates`, { createdAt: MADE });
    expect(res.status).toBe(404);
  });

  it('a later edit stamps the entry, which is what an edit means', async () => {
    const docId = await anEntry();
    await call('PUT', `/entries/${docId}/dates`, { createdAt: MADE, updatedAt: EDITED });
    await call('PATCH', `/entries/${docId}`, { title: 'and then, later' });

    const read = await call('GET', `/entries/${docId}`);
    expect(read.json['updatedAt'] as number).toBeGreaterThan(EDITED);
    expect(read.json['createdAt']).toBe(MADE);
  });
});

describe.skipIf(!addonBuilt)('listing without a page', () => {
  beforeAll(async () => {
    const unlocked = await call('POST', '/vault/unlock', {
      path: containerPath,
      password: PASSWORD,
    });
    session = unlocked.json.session ?? '';
    notebookId = '';
  }, 300_000);

  it('answers with more than fifty entries when no limit is asked for', async () => {
    const where = await somewhere();
    for (let n = 0; n < 60; n += 1) {
      await call('POST', '/entries', { notebookId: where, title: `bulk ${n}`, tags: [] });
    }
    const all = await call('GET', '/entries');
    expect(all.status).toBe(200);
    expect(all.json.entries!.length).toBeGreaterThan(50);
    expect(all.json.entries!.filter((e) => e.title.startsWith('bulk ')).length).toBe(60);
  });

  it('still gives a page to a caller that asks for one', async () => {
    const page = await call('GET', '/entries?limit=10');
    expect(page.status).toBe(200);
    expect(page.json.entries).toHaveLength(10);
  });

  it('answers a tag filter with every entry carrying it', async () => {
    const where = await somewhere();
    for (let n = 0; n < 55; n += 1) {
      await call('POST', '/entries', { notebookId: where, title: `tagged ${n}`, tags: ['bulk'] });
    }
    const filtered = await call('GET', '/entries?tag=bulk');
    expect(filtered.json.entries!.length).toBe(55);
  });
});

describe('an icon, stated alike on both sides', () => {
  it('keeps an entry’s icon under the key @wrenmi/core reads, and accepts the same icons', () => {
    expect(contract.ICON_KEY).toBe(ICON_KEY);
    expect(contract.ICON.source).toBe(ICON.source);
    expect(contract.ICON.flags).toBe(ICON.flags);
    expect(contract.SECTION_ANCHOR.source).toBe(markdown.ANCHOR.source);
  });
});

describe.skipIf(!addonBuilt)('icons over the API', () => {
  beforeAll(async () => {
    const unlocked = await call('POST', '/vault/unlock', { path: containerPath, password: PASSWORD });
    session = unlocked.json.session ?? '';
    notebookId = '';
  }, 300_000);

  it('gives an entry, a notebook, a tag and a pin group an icon, each read back where the sidebar reads it, and no date moves', async () => {
    const where = await somewhere();
    const made = await call('POST', '/entries', { notebookId: where, title: 'Iconic', body: 'text', tags: ['medicine'] });
    const docId = made.json.docId!;
    const before = await call('GET', `/entries/${docId}`);

    expect((await call('PUT', `/entries/${docId}/icon`, { icon: 'emoji:🌻' })).status).toBe(200);
    expect((await call('PUT', `/notebooks/${where}/icon`, { icon: 'lucide:sun' })).status).toBe(204);
    expect((await call('POST', '/entries/tags/icon', { tag: 'Medicine', icon: 'phosphor:pill' })).status).toBe(204);

    const after = await call('GET', `/entries/${docId}`);
    expect(after.json['icon']).toBe('emoji:🌻');
    expect(after.json['updatedAt']).toBe(before.json['updatedAt']);
    const listed = (await call('GET', '/entries')).json['entries'] as unknown as { docId: string; icon: string | null }[];
    expect(listed.find((e) => e.docId === docId)?.icon).toBe('emoji:🌻');
    const books = (await call('GET', '/notebooks')).json['notebooks'] as { docId: string; icon: string | null }[];
    expect(books.find((n) => n.docId === where)?.icon).toBe('lucide:sun');
    expect(((await call('GET', '/entries/tags')).json['icons'] as Record<string, string>)['medicine']).toBe('phosphor:pill');

    const group = await call('POST', '/pins/groups', { name: 'Iconic group' });
    const groupId = ((group.json['items'] as { type: string; name?: string; groupId?: string }[]).find((i) => i.name === 'Iconic group'))!.groupId!;
    const pins = await call('POST', '/pins/icon', { groupId, icon: 'emoji:⭐' });
    expect((pins.json['items'] as { groupId?: string; icon?: string }[]).find((i) => i.groupId === groupId)?.icon).toBe('emoji:⭐');

    await call('PUT', `/entries/${docId}/icon`, { icon: null });
    expect((await call('GET', `/entries/${docId}`)).json['icon']).toBeNull();
  });

  it('refuses what is not an icon, and a thing that is not there', async () => {
    const where = await somewhere();
    expect((await call('PUT', `/notebooks/${where}/icon`, { icon: '<svg onload=x>' })).status).toBe(400);
    expect((await call('PUT', `/notebooks/${'0'.repeat(32)}/icon`, { icon: 'emoji:🌻' })).status).toBe(404);
    expect((await call('POST', '/entries/tags/icon', { tag: 'nobody-has-this', icon: 'emoji:🌻' })).status).toBe(404);
  });
});

describe('the thumbnail choice, named alike on both sides', () => {
  it('names it as @wrenmi/core reads it', () => {
    expect([contract.ENTRY_META_FIELD, contract.THUMBNAIL_KEY, contract.NO_THUMBNAIL]).toEqual([
      ENTRY_META_FIELD,
      THUMBNAIL_KEY,
      NO_THUMBNAIL,
    ]);
  });

  it('and the imported details beside it', () => {
    expect(contract.IMPORTED_KEY).toBe(IMPORTED_KEY);
  });

  it('and the main audio', () => {
    expect(contract.MAIN_AUDIO_KEY).toBe(MAIN_AUDIO_KEY);
  });
});

describe.skipIf(!addonBuilt)('what the list says of each entry', () => {
  beforeAll(async () => {
    const unlocked = await call('POST', '/vault/unlock', {
      path: containerPath,
      password: PASSWORD,
    });
    session = unlocked.json.session ?? '';
    notebookId = '';
  }, 300_000);

  const listed = async (docId: string) =>
    (await call('GET', '/entries')).json.entries!.find((entry) => entry.docId === docId);

  it('carries an excerpt of the body and its first picture, and follows an edit', async () => {
    const first = 'e'.repeat(32);
    const second = 'f'.repeat(32);
    const made = await call('POST', '/entries', {
      notebookId: await somewhere(),
      title: 'with a picture',
      bodyState: bodyStateWith([first, second]),
    });
    const docId = made.json.docId!;
    expect(await listed(docId)).toMatchObject({
      excerpt: 'a day with a picture in it',
      thumbnail: first,
    });

    await call('PATCH', `/entries/${docId}`, { bodyState: bodyStateWith([second]) });
    expect((await listed(docId))?.thumbnail).toBe(second);
    await call('PATCH', `/entries/${docId}`, { bodyState: bodyStateWith([]) });
    expect((await listed(docId))?.thumbnail).toBeNull();
  });
});

describe.skipIf(!addonBuilt)('deleting a tag', () => {
  const make = async (title: string, tags: string[]): Promise<string> =>
    (await call('POST', '/entries', { notebookId: await somewhere(), title, body: 'x', tags })).json
      .docId!;
  const usage = async (tag: string) =>
    (await call('GET', `/entries/tags/usage?tag=${encodeURIComponent(tag)}`)).json as {
      live: number;
      trashed: number;
    };

  it('counts live and trashed entries apart, folding case as the tag row does', async () => {
    await make('usage one', ['Harbour']);
    await make('usage two', ['harbour', 'other']);
    const trashed = await make('usage three', ['HARBOUR']);
    await call('DELETE', `/entries/${trashed}`);

    expect(await usage('harbour')).toEqual({ live: 2, trashed: 1 });
    expect(await usage('  Harbour ')).toEqual({ live: 2, trashed: 1 });
    expect(await usage('never-used-anywhere')).toEqual({ live: 0, trashed: 0 });
  });

  it('takes the tag off every entry, the trash included, and leaves the rest', async () => {
    const one = await make('removal one', ['Lighthouse', 'keep-me']);
    const gone = await make('removal two', ['lighthouse']);
    await call('DELETE', `/entries/${gone}`);

    const removed = await call('POST', '/entries/tags/delete', { tag: 'LIGHTHOUSE' });
    expect(removed.status).toBe(200);
    expect(removed.json.entries).toBe(2);

    expect((await call('GET', `/entries/${one}`)).json.tags).toEqual(['keep-me']);
    await call('POST', `/entries/${gone}/restore`);
    expect((await call('GET', `/entries/${gone}`)).json.tags).toEqual([]);
    expect((await call('GET', '/entries/tags')).json.tags).not.toContain('Lighthouse');
    expect(await usage('lighthouse')).toEqual({ live: 0, trashed: 0 });
  });

  it('does not move an entry’s last-edited date', async () => {
    const docId = await make('dated', ['breakwater']);
    const before = (await call('GET', `/entries/${docId}`)).json.updatedAt;
    await new Promise((resolve) => setTimeout(resolve, 5));
    await call('POST', '/entries/tags/delete', { tag: 'breakwater' });
    expect((await call('GET', `/entries/${docId}`)).json.updatedAt).toBe(before);
  });

  it('renames a tag everywhere, the trash included, without moving last-edited', async () => {
    const one = await make('rename one', ['Estuary', 'keep']);
    const gone = await make('rename two', ['estuary']);
    await call('DELETE', `/entries/${gone}`);
    const before = (await call('GET', `/entries/${one}`)).json.updatedAt;
    await new Promise((resolve) => setTimeout(resolve, 5));

    const renamed = await call('POST', '/entries/tags/rename', { from: 'ESTUARY', to: 'River mouth' });
    expect(renamed.status).toBe(200);
    expect(renamed.json.entries).toBe(2);

    const after = (await call('GET', `/entries/${one}`)).json;
    expect([...(after.tags ?? [])].sort()).toEqual(['River mouth', 'keep']);
    expect(after.updatedAt).toBe(before);
    expect((await call('GET', `/entries/${gone}`)).json.tags).toEqual(['River mouth']);
    expect(await usage('estuary')).toEqual({ live: 0, trashed: 0 });
  });

  it('merges into a tag that exists, and renames a change of case', async () => {
    const both = await make('merge', ['shoal', 'reef']);
    await call('POST', '/entries/tags/rename', { from: 'shoal', to: 'Reef' });
    expect((await call('GET', `/entries/${both}`)).json.tags).toHaveLength(1);

    const cased = await make('case', ['tide']);
    await call('POST', '/entries/tags/rename', { from: 'tide', to: 'Tide' });
    expect((await call('GET', `/entries/${cased}`)).json.tags).toEqual(['Tide']);
  });

  it('refuses a new name with a comma in it, which the tag field could never type again', async () => {
    expect((await call('POST', '/entries/tags/rename', { from: 'x', to: 'a, b' })).status).toBe(400);
    expect((await call('POST', '/entries/tags/rename', { from: 'x', to: '  ' })).status).toBe(400);
  });

  it('answers 0 for a tag nothing carries, and refuses an empty one', async () => {
    expect((await call('POST', '/entries/tags/delete', { tag: 'no-such-tag' })).json.entries).toBe(0);
    expect((await call('POST', '/entries/tags/delete', { tag: '   ' })).status).toBe(400);
    expect((await call('GET', '/entries/tags/usage?tag=')).status).toBe(400);
  });
});

describe.skipIf(!addonBuilt)('every tag, for Settings › Tags', () => {
  const make = async (title: string, tags: string[]): Promise<string> =>
    (await call('POST', '/entries', { notebookId: await somewhere(), title, body: 'x', tags })).json
      .docId!;
  type Row = { name: string; live: number; trashed: number; files: number; colour: string | null; icon: string | null };
  const overview = async (): Promise<Row[]> => {
    const got = await call('GET', '/entries/tags/overview');
    if (got.status !== 200) throw new Error(JSON.stringify(got));
    return got.json.tags as unknown as Row[];
  };
  const row = async (name: string) => (await overview()).find((tag) => tag.name.toLowerCase() === name.toLowerCase());

  it('counts live and trashed apart, and lists a tag only the trash carries', async () => {
    await make('overview one', ['Cairn']);
    const gone = await make('overview two', ['cairn', 'Scree']);
    await call('DELETE', `/entries/${gone}`);

    expect(await row('cairn')).toMatchObject({ live: 1, trashed: 1, files: 0, colour: null, icon: null });
    expect(await row('scree')).toMatchObject({ live: 0, trashed: 1 });
    expect((await call('GET', '/entries/tags')).json.tags).not.toContain('Scree');
  });

  it('carries the colour, and forgets a tag once it is deleted for good', async () => {
    await call('POST', '/entries/tags/colour', { tag: 'cairn', colour: 'fern' });
    expect((await row('cairn'))?.colour).toBe('fern');

    await call('POST', '/entries/tags/delete', { tag: 'Cairn' });
    expect(await row('cairn')).toBeUndefined();
  });

  it('is sorted by name', async () => {
    const names = (await overview()).map((tag) => tag.name);
    expect(names).toEqual([...names].sort());
  });
});

describe.skipIf(!addonBuilt)('a tag’s colour', () => {
  const make = async (title: string, tags: string[]): Promise<string> =>
    (await call('POST', '/entries', { notebookId: await somewhere(), title, body: 'x', tags })).json
      .docId!;
  const colours = async () =>
    (await call('GET', '/entries/tags')).json.colours as Record<string, string>;

  it('names the same seven colours as the repository', () => {
    expect([...TAG_COLOURS]).toEqual([...TagColour.options]);
  });

  it('has none by default, and is set and cleared on the folded tag', async () => {
    await make('colour one', ['Meadow']);
    expect((await colours())['Meadow']).toBeUndefined();

    const set = await call('POST', '/entries/tags/colour', { tag: 'MEADOW', colour: 'fern' });
    expect(set.status).toBe(204);
    expect((await colours())['Meadow']).toBe('fern');

    await call('POST', '/entries/tags/colour', { tag: 'meadow', colour: null });
    expect((await colours())['Meadow']).toBeUndefined();
  });

  it('does not move an entry’s last-edited date', async () => {
    const docId = await make('colour dated', ['orchard']);
    const before = (await call('GET', `/entries/${docId}`)).json.updatedAt;
    await new Promise((resolve) => setTimeout(resolve, 5));
    await call('POST', '/entries/tags/colour', { tag: 'orchard', colour: 'saffron' });
    expect((await call('GET', `/entries/${docId}`)).json.updatedAt).toBe(before);
  });

  it('goes with the name on a rename, and a merge keeps the colour it merges into', async () => {
    await make('colour rename', ['copse']);
    await call('POST', '/entries/tags/colour', { tag: 'copse', colour: 'amethyst' });
    await call('POST', '/entries/tags/rename', { from: 'copse', to: 'Spinney' });
    expect((await colours())['Spinney']).toBe('amethyst');

    await make('colour merge', ['thicket', 'grove']);
    await call('POST', '/entries/tags/colour', { tag: 'thicket', colour: 'rose' });
    await call('POST', '/entries/tags/colour', { tag: 'grove', colour: 'cornflower' });
    await call('POST', '/entries/tags/rename', { from: 'thicket', to: 'grove' });
    expect((await colours())['grove']).toBe('cornflower');
  });

  it('leaves nothing behind when the tag goes, so a new tag of that name starts plain', async () => {
    const docId = await make('colour delete', ['hedgerow']);
    await call('POST', '/entries/tags/colour', { tag: 'hedgerow', colour: 'cinnabar' });
    await call('POST', '/entries/tags/delete', { tag: 'hedgerow' });
    await call('PATCH', `/entries/${docId}`, { tags: ['hedgerow'] });
    expect((await colours())['hedgerow']).toBeUndefined();

    await call('POST', '/entries/tags/colour', { tag: 'hedgerow', colour: 'jaffa' });
    await call('PATCH', `/entries/${docId}`, { tags: [] });
    await call('PATCH', `/entries/${docId}`, { tags: ['hedgerow'] });
    expect((await colours())['hedgerow']).toBeUndefined();
  });

  it('survives the trash, because the tag does', async () => {
    const docId = await make('colour trash', ['bramble']);
    await call('POST', '/entries/tags/colour', { tag: 'bramble', colour: 'jaffa' });
    await call('DELETE', `/entries/${docId}`);
    await call('POST', `/entries/${docId}/restore`);
    expect((await colours())['bramble']).toBe('jaffa');
  });

  it('refuses a colour not on the list, and a tag nothing carries', async () => {
    await make('colour refuse', ['heath']);
    expect((await call('POST', '/entries/tags/colour', { tag: 'heath', colour: 'red' })).status).toBe(400);
    expect(
      (await call('POST', '/entries/tags/colour', { tag: 'no-such-tag', colour: 'fern' })).status,
    ).toBe(404);
  });
});

describe('history, named alike on both sides', () => {
  it('has the same reasons, and keeps the same number for the same time', async () => {
    const db = await import('@wrenmi/db');
    expect([...contract.VersionReason.options]).toEqual([...db.VERSION_REASONS]);
    expect(contract.KEEP_VERSIONS).toBe(db.KEEP_VERSIONS);
    expect(contract.KEEP_VERSIONS_DAYS * 24 * 60 * 60 * 1000).toBe(db.KEEP_VERSIONS_FOR_MS);
    expect(contract.DEFAULT_WRITING).toEqual(db.DEFAULT_WRITING);
  });
});

describe.skipIf(!addonBuilt)('an entry’s history over the API', () => {
  const stateOf = (text: string): string => Buffer.from(encodeState(documentWithText(text))).toString('base64');

  async function written(title: string, text: string): Promise<string> {
    const created = await call('POST', '/entries', { notebookId: await somewhere(), title, body: '' });
    const docId = created.json.docId!;
    await call('PATCH', `/entries/${docId}`, { bodyState: stateOf(text) });
    return docId;
  }

  it('keeps the text before a writing session, and not before every save', async () => {
    const docId = await written('History one', 'the first session');
    await call('PATCH', `/entries/${docId}`, { bodyState: stateOf('more of the first session') });
    expect((await call('GET', `/entries/${docId}/versions`)).json['versions']).toEqual([]);

    await call('PATCH', `/entries/${docId}`, { bodyState: stateOf('the second session'), startsSession: true });
    const list = (await call('GET', `/entries/${docId}/versions`)).json['versions'] as contract.EntryVersionSummary[];
    expect(list).toHaveLength(1);
    expect(list[0]!.reason).toBe('session');

    const detail = (await call('GET', `/entries/${docId}/versions/${list[0]!.versionId}`)).json as unknown as contract.EntryVersionDetail;
    expect(detail.title).toBe('History one');
    expect(detail.markdown).toBe('more of the first session\n');
    expect(detail.current.markdown).toBe('the second session\n');
  });

  it('restores a version, keeping the text it replaced', async () => {
    const docId = await written('History two', 'what I meant');
    await call('PATCH', `/entries/${docId}`, { title: 'Second thoughts', bodyState: stateOf('what I wrote instead'), startsSession: true });
    const [original] = (await call('GET', `/entries/${docId}/versions`)).json['versions'] as contract.EntryVersionSummary[];

    const restored = await call('POST', `/entries/${docId}/versions/${original!.versionId}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.json.title).toBe('History two');
    expect(restored.json.body).toBe('what I meant');

    const after = (await call('GET', `/entries/${docId}/versions`)).json['versions'] as contract.EntryVersionSummary[];
    expect(after.map((v) => v.reason)).toEqual(['restore', 'session']);
    const replaced = (await call('GET', `/entries/${docId}/versions/${after[0]!.versionId}`)).json as unknown as contract.EntryVersionDetail;
    expect(replaced.markdown).toBe('what I wrote instead\n');
  });

  it('forgets one entry’s versions, then every one, and weighs them first', async () => {
    const docId = await written('History three', 'one');
    await call('PATCH', `/entries/${docId}`, { bodyState: stateOf('two'), startsSession: true });
    const usage = (await call('GET', '/entries/versions')).json as unknown as contract.VersionUsage;
    expect(usage.count).toBeGreaterThanOrEqual(1);
    expect(usage.byteLength).toBeGreaterThan(0);

    expect((await call('DELETE', `/entries/${docId}/versions`)).json['forgotten']).toBe(1);
    expect((await call('GET', `/entries/${docId}/versions`)).json['versions']).toEqual([]);
    await call('DELETE', '/entries/versions');
    expect((await call('GET', '/entries/versions')).json).toEqual({ count: 0, byteLength: 0 });
  });

  it('says on each version what the session after it changed: words, a field by its name, both sides', async () => {
    const NONE = { link: 0, picture: 0, file: 0, recording: 0 };
    const docId = await written('History four', 'call the plumber');
    const field = (await call('POST', '/fields', { name: 'Urgent', type: 'yesno' })).json as unknown as { fieldId: string };
    await call('PATCH', `/entries/${docId}`, { fields: { [field.fieldId]: true }, startsSession: true });
    await call('PATCH', `/entries/${docId}`, { bodyState: stateOf('called the plumber'), fields: { [field.fieldId]: true }, startsSession: true });
    const list = (await call('GET', `/entries/${docId}/versions`)).json['versions'] as contract.EntryVersionSummary[];
    expect(list.map((v) => v.changes)).toEqual([
      {
        words: true,
        title: false,
        text: { words: 1, added: NONE, removed: NONE, formatting: false },
        icon: false,
        fields: [],
      },
      { words: false, title: false, icon: false, fields: [{ fieldId: field.fieldId, name: 'Urgent', type: 'yesno', before: null, after: true }] },
    ]);

    expect((await call('DELETE', `/entries/${docId}/versions/${list[0]!.versionId}`)).json['forgotten']).toBe(1);
    expect(((await call('GET', `/entries/${docId}/versions`)).json['versions'] as contract.EntryVersionSummary[]).map((v) => v.versionId)).toEqual([
      list[1]!.versionId,
    ]);
    expect((await call('DELETE', `/entries/${docId}/versions/${list[0]!.versionId}`)).status).toBe(404);
  });

  it('lists the heaviest histories first, and weighs the trash without opening it', async () => {
    const light = await written('History light', 'one');
    await call('PATCH', `/entries/${light}`, { bodyState: stateOf('two'), startsSession: true });
    const heavy = await written('History heavy', 'a long first draft '.repeat(50));
    for (const text of ['a second long draft '.repeat(50), 'a third long draft '.repeat(50)]) {
      await call('PATCH', `/entries/${heavy}`, { bodyState: stateOf(text), startsSession: true });
    }
    const listed = (await call('GET', '/entries/versions/by-entry')).json as unknown as contract.VersionUsageByEntry;
    const mine = listed.entries.filter((e) => e.docId === heavy || e.docId === light);
    expect(mine.map((e) => e.title)).toEqual(['History heavy', 'History light']);
    expect(mine[0]!.count).toBe(2);
    expect(mine[0]!.byteLength).toBeGreaterThan(mine[1]!.byteLength);

    const before = (await call('GET', '/entries/trash/usage')).json as unknown as contract.TrashUsage;
    await call('DELETE', `/entries/${heavy}`);
    const after = (await call('GET', '/entries/trash/usage')).json as unknown as contract.TrashUsage;
    expect(after.count).toBe(before.count + 1);
    expect(after.byteLength).toBeGreaterThan(before.byteLength);
    const trashed = ((await call('GET', '/entries/versions/by-entry')).json as unknown as contract.VersionUsageByEntry).entries.find(
      (e) => e.docId === heavy,
    );
    expect(trashed?.trashed).toBe(true);
  });

  it('keeps nothing while the vault is set not to', async () => {
    await call('PATCH', '/settings', { writing: { keepVersions: false } });
    try {
      const docId = await written('History four', 'one');
      await call('PATCH', `/entries/${docId}`, { bodyState: stateOf('two'), startsSession: true });
      expect((await call('GET', `/entries/${docId}/versions`)).json['versions']).toEqual([]);
    } finally {
      await call('PATCH', '/settings', { writing: { keepVersions: true } });
    }
  });

  it('has no versions to show of an entry deleted permanently', async () => {
    const docId = await written('History five', 'secret');
    await call('PATCH', `/entries/${docId}`, { bodyState: stateOf('less secret'), startsSession: true });
    const [kept] = (await call('GET', `/entries/${docId}/versions`)).json['versions'] as contract.EntryVersionSummary[];
    await call('DELETE', `/entries/${docId}?permanent=true`);
    expect((await call('GET', `/entries/${docId}/versions`)).status).toBe(404);
    expect((await call('GET', `/entries/${docId}/versions/${kept!.versionId}`)).status).toBe(404);
    expect((await call('POST', `/entries/${docId}/versions/${kept!.versionId}/restore`)).status).toBe(404);
  });
});

describe.skipIf(!addonBuilt)('an entry edited as Markdown over the API', () => {
  const NOTE = '# Lisbon\n\nThe first paragraph.\n\nThe last paragraph.\n';

  async function writtenAs(title: string, text: string): Promise<string> {
    const created = await call('POST', '/entries', { notebookId: await somewhere(), title, body: '' });
    const docId = created.json.docId!;
    await call('PATCH', `/entries/${docId}`, { bodyState: Buffer.from(markdown.markdownToState(text).state).toString('base64') });
    return docId;
  }

  async function identities(docId: string): Promise<string[]> {
    const state = Buffer.from((await call('GET', `/entries/${docId}`)).json.bodyState as string, 'base64');
    return bodyFragment(documentFrom(state))
      .toArray()
      .map((child) => {
        const id = (child as Y.XmlElement)._item?.id;
        return id === undefined ? '?' : `${id.client}:${id.clock}`;
      });
  }

  it('reads the body out as Wrenmi Journal Markdown', async () => {
    const docId = await writtenAs('Markdown one', NOTE);
    expect((await call('GET', `/entries/${docId}/markdown`)).json).toEqual({ markdown: NOTE });
  });

  it('writes nothing at all for text that changes nothing — not even Last edited', async () => {
    const docId = await writtenAs('Markdown two', NOTE);
    const before = (await call('GET', `/entries/${docId}`)).json;
    const reply = await call('PUT', `/entries/${docId}/markdown`, { markdown: NOTE, title: 'Markdown two', tags: [], startsSession: true });
    expect(reply.status).toBe(200);
    expect(reply.json.updatedAt).toBe(before.updatedAt);
    expect(reply.json.bodyState).toBe(before.bodyState);
    expect((await call('GET', `/entries/${docId}/versions`)).json['versions']).toEqual([]);
  });

  it('replaces only the block that changed, keeping a version before the first write', async () => {
    const docId = await writtenAs('Markdown three', NOTE);
    const before = await identities(docId);

    const edited = NOTE.replace('The first paragraph.', 'The first paragraph, edited.');
    const reply = await call('PUT', `/entries/${docId}/markdown`, { markdown: edited, startsSession: true });
    expect(reply.status).toBe(200);
    expect((await call('GET', `/entries/${docId}/markdown`)).json).toEqual({ markdown: edited });

    const after = await identities(docId);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[2]).toBe(before[2]);

    const versions = (await call('GET', `/entries/${docId}/versions`)).json['versions'] as contract.EntryVersionSummary[];
    expect(versions.map((v) => v.reason)).toEqual(['markdown']);
    const kept = (await call('GET', `/entries/${docId}/versions/${versions[0]!.versionId}`)).json as unknown as contract.EntryVersionDetail;
    expect(kept.markdown).toBe(NOTE);

    await call('PUT', `/entries/${docId}/markdown`, { markdown: `${edited}\nMore.\n` });
    expect((await call('GET', `/entries/${docId}/versions`)).json['versions']).toHaveLength(1);
  });

  it('reads a paste without storing it, and keeps a first --- as text', async () => {
    const reply = await call('POST', '/markdown/document', { markdown: '---\ntitle: x\n---\n\n**bold**\n' });
    expect(reply.status).toBe(200);
    const content = reply.json['content'] as { type: string }[];
    expect(content.map((b) => b.type)).toEqual(['horizontalRule', 'heading', 'paragraph']);
    expect(JSON.stringify(content)).toContain('title: x');
  });

  it('takes a file’s front matter off when asked, and returns it as written', async () => {
    const reply = await call('POST', '/markdown/document', { markdown: '---\r\ntitle: x\r\ntags: [a]\r\n---\r\n\r\n**bold**\r\n', frontMatter: true });
    expect(reply.status).toBe(200);
    expect(reply.json['frontMatter']).toBe('title: x\ntags: [a]');
    expect((reply.json['content'] as { type: string }[]).map((b) => b.type)).toEqual(['paragraph']);
    const none = await call('POST', '/markdown/document', { markdown: 'Just words.', frontMatter: true });
    expect(none.json['frontMatter']).toBeNull();
  });

  it('answers 404 for an entry that is not there', async () => {
    expect((await call('GET', `/entries/${'0'.repeat(32)}/markdown`)).status).toBe(404);
    expect((await call('PUT', `/entries/${'0'.repeat(32)}/markdown`, { markdown: 'x' })).status).toBe(404);
  });
});
