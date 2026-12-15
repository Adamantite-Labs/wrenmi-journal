import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
let sessions: VaultSessionManager | undefined;

interface Reply {
  readonly status: number;
  readonly json: {
    readonly error?: { readonly code: string; readonly message: string };
    readonly session?: string;
    readonly docId?: string;
    readonly notebooks?: {
      docId: string;
      title: string;
      parentId: string | null;
      role: 'uncategorised' | null;
    }[];
    readonly entries?: { docId: string; title: string; notebookId: string | null }[];
    readonly directEntries?: number;
    readonly totalEntries?: number;
    readonly descendants?: { docId: string; title: string; depth: number; entries: number }[];
    readonly fields?: { fieldId: string; name: string; type: string; options: string[]; position: number }[];
    readonly fieldId?: string;
    readonly bodyState?: string;
    readonly [key: string]: unknown;
  };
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
        resolve({
          status: res.statusCode ?? 0,
          json: (text === '' ? {} : JSON.parse(text)) as Reply['json'],
        });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const makeBook = async (title: string, parentId: string | null = null): Promise<string> => {
  const made = await call('POST', '/notebooks', { title, parentId });
  return made.json.docId ?? '';
};

const makeEntry = async (title: string, notebookId: string): Promise<string> => {
  const made = await call('POST', '/entries', { title, body: 'x', notebookId });
  return made.json.docId ?? '';
};

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');

  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'document-api-'));
  containerPath = join(workspace, 'container');
  socketPath = socketPathFor(`wj-test-document-${String(process.pid)}`);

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

  const unlocked = await call(
    'POST',
    '/vault/unlock',
    { path: containerPath, password: PASSWORD },
    '',
  );
  session = unlocked.json.session ?? '';
}, 300_000);

afterAll(async () => {
  if (server !== undefined) await server.close();
  if (sessions !== undefined) await sessions.lock();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('one entry, read for a document', () => {
  it('carries the title, the body, its pictures, its embeds and its links’ words, and nothing about the journal', async () => {
    const book = await makeBook('Letters');
    const target = await makeEntry('That long day', book);
    const embedded = await makeEntry('The inner one', book);
    await call('PUT', `/entries/${embedded}/markdown`, { markdown: 'Inner words.\n' });
    const picture = (await call('POST', '/attachments', { mediaType: 'image/png', data: Buffer.from('a png').toString('base64') })).json
      .blobId as string;
    const letter = await makeEntry('A letter home', book);
    const put = await call('PUT', `/entries/${letter}/markdown`, {
      markdown:
        `Dear Ada, see [that day](wrenmi:entry/${target}) and ![the car](wrenmi:${picture}).\n\n` +
        `!<wrenmi:entry/${embedded}>\n\n!<wrenmi:entry/${letter}>\n`,
      tags: ['private'],
    });
    expect(put.status).toBe(200);

    const read = await call('GET', `/entries/${letter}/document`);
    expect(read.status).toBe(200);
    expect(Object.keys(read.json).sort()).toEqual(['createdAt', 'doc', 'embeds', 'fileNames', 'linkTitles', 'notes', 'pictures', 'title', 'updatedAt']);
    expect(read.json['notes']).toEqual([]);
    expect(read.json['title']).toBe('A letter home');
    expect(JSON.stringify(read.json['doc'])).toContain('Dear Ada');
    expect(read.json['pictures']).toEqual([{ blobId: picture, mediaType: 'image/png', data: Buffer.from('a png').toString('base64') }]);
    expect(read.json['linkTitles']).toEqual([{ docId: target, title: 'That long day' }]);
    const embeds = read.json['embeds'] as { docId: string; title: string; doc: unknown }[];
    expect(embeds.map((e) => [e.docId, e.title])).toEqual([[embedded, 'The inner one']]);
    expect(JSON.stringify(embeds[0]?.doc)).toContain('Inner words.');
    const all = JSON.stringify(read.json);
    expect(all).not.toContain('private');
    expect(all).not.toContain('Letters');
    expect(all).not.toContain(book);
  });

  it('gives a renamed file by its new name, to the document and to the Markdown view', async () => {
    const book = await makeBook('Songs');
    const file = (await call('POST', '/attachments', { mediaType: 'text/plain', data: Buffer.from('words').toString('base64'), name: 'old name.txt' })).json
      .blobId as string;
    const entry = await makeEntry('Lyrics', book);
    expect((await call('PUT', `/entries/${entry}/markdown`, { markdown: `See ![old name.txt](wrenmi:file/${file}).\n` })).status).toBe(200);
    expect((await call('PUT', `/attachments/${file}/name`, { name: 'Το νέο όνομα.txt' })).status).toBeLessThan(300);

    const read = await call('GET', `/entries/${entry}/document`);
    expect(read.json['fileNames']).toEqual([{ blobId: file, name: 'Το νέο όνομα.txt' }]);
    const view = await call('GET', `/entries/${entry}/markdown`);
    expect(view.json['markdown']).toContain(`![Το νέο όνομα.txt](wrenmi:file/${file})`);
    expect(view.json['markdown']).not.toContain('old name');
  });

  it('answers 404 for an entry that is not there, and 400 for an id that is not one', async () => {
    expect((await call('GET', `/entries/${'0'.repeat(32)}/document`)).status).toBe(404);
    expect((await call('GET', '/entries/not-an-id/document')).status).toBe(400);
  });
});
