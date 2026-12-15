import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { DAY_MS } from './empty-trash.js';
import { SESSION_HEADER, buildRoutes } from './routes.js';
import { startApiServer, type ApiServer } from './server.js';
import { socketPathFor } from './socket.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const PASSWORD = 'a sufficiently long test passphrase';
const START = Date.UTC(2026, 0, 1);

let server: ApiServer;
let socketPath = '';
let workspace = '';
let containerPath = '';
let session = '';
let sessions: VaultSessionManager | undefined;

interface Reply {
  readonly status: number;
  readonly json: {
    readonly error?: { readonly code: string };
    readonly session?: string;
    readonly docId?: string;
    readonly entries?: number | { docId: string; title: string }[];
    readonly notebooks?: number | { docId: string; title: string }[];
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

const at = (days: number) => vi.setSystemTime(START + days * DAY_MS);

const unlock = async () => {
  await sessions?.lock();
  session = (await call('POST', '/vault/unlock', { path: containerPath, password: PASSWORD }, '')).json.session ?? '';
};

const makeBook = async (title: string, parentId: string | null = null) =>
  (await call('POST', '/notebooks', { title, parentId })).json.docId ?? '';
const makeEntry = async (title: string, notebookId: string) =>
  (await call('POST', '/entries', { title, body: 'x', notebookId })).json.docId ?? '';

const list = <T>(value: unknown) => (Array.isArray(value) ? (value as T[]) : []);
const trashedTitles = async () =>
  list<{ title: string }>((await call('GET', '/entries?deleted=true')).json.entries).map((e) => e.title).sort();
const trashedBooks = async () =>
  list<{ title: string }>((await call('GET', '/notebooks?deleted=true')).json.notebooks).map((n) => n.title).sort();

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');

  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'empty-trash-'));
  containerPath = join(workspace, 'container');
  socketPath = socketPathFor(`wj-test-empty-trash-${String(process.pid)}`);

  const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
  writeFileSync(containerPath, createContainer(randomBytes, { regionBytes: 512 * 1024 }).bytes);
  const argon2id = await loadArgon2id();
  await createVault({
    path: containerPath,
    slot: 1,
    password: new TextEncoder().encode(PASSWORD),
    argon2id,
    randomBytes,
  });

  sessions = new VaultSessionManager(argon2id);
  server = await startApiServer(buildRoutes(sessions), { socketPath });
}, 300_000);

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  if (server !== undefined) await server.close();
  if (sessions !== undefined) await sessions.lock();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('Empty trash', () => {
  it('destroys every entry and notebook in the trash, with what a notebook took, and nothing else', async () => {
    await unlock();
    const book = await makeBook('Going');
    const inner = await makeBook('Inside', book);
    const swept = await makeEntry('Swept', inner);
    const home = await makeBook('Staying');
    const alone = await makeEntry('Alone', home);
    const kept = await makeEntry('Kept', home);

    await call('DELETE', `/entries/${alone}`);
    await call('DELETE', `/notebooks/${book}`);
    expect(await trashedTitles()).toEqual(['Alone', 'Swept']);
    expect(await trashedBooks()).toEqual(['Going', 'Inside']);

    const emptied = await call('POST', '/trash/empty');
    expect(emptied.status).toBe(200);
    expect(emptied.json).toEqual({ entries: 2, notebooks: 2, done: true });

    expect(await trashedTitles()).toEqual([]);
    expect(await trashedBooks()).toEqual([]);
    expect((await call('GET', `/entries/${swept}`)).status).toBe(404);
    expect((await call('GET', `/entries/${alone}`)).status).toBe(404);
    expect((await call('GET', `/entries/${kept}`)).status).toBe(200);

    expect((await call('POST', '/trash/empty')).json).toEqual({ entries: 0, notebooks: 0, done: true });
  });

  it('weighs one trashed entry, or what one trashed notebook would take, as delete forever destroys them', async () => {
    await unlock();
    const book = await makeBook('Weighed');
    const swept = await makeEntry('Swept with it', book);
    const home = await makeBook('Home');
    const alone = await makeEntry('Alone', home);
    const live = await makeEntry('Live', home);
    await call('DELETE', `/entries/${alone}`);
    await call('DELETE', `/notebooks/${book}`);

    type Weight = { count: number; byteLength: number };
    const weigh = async (query: string) => (await call('GET', `/entries/trash/usage${query}`)).json as unknown as Weight;
    const whole = await weigh('');
    const one = await weigh(`?entry=${alone}`);
    const took = await weigh(`?notebook=${book}`);
    expect(one.count).toBe(1);
    expect(took.count).toBe(1);
    expect(one.byteLength).toBeGreaterThan(0);
    expect(one.byteLength + took.byteLength).toBe(whole.byteLength);
    expect(await weigh(`?entry=${alone}&notebook=${book}&entry=${alone}`)).toEqual(whole);
    expect(await weigh(`?entry=${live}`)).toMatchObject({ count: 0, byteLength: 0, files: 0 });
    expect((await call('GET', '/entries/trash/usage?entry=nothex')).status).toBe(400);

    await call('POST', `/notebooks/${book}/purge`);
    expect(await weigh(`?notebook=${book}`)).toMatchObject({ count: 0, byteLength: 0, files: 0 });
    expect((await call('GET', `/entries/${swept}`)).status).toBe(404);
    await call('POST', '/trash/empty');
  });

  it('answers only an unlocked session', async () => {
    expect((await call('POST', '/trash/empty', undefined, '')).status).toBe(401);
  });
});

describe.skipIf(!addonBuilt)('the trash empties itself', () => {
  it('is on, at thirty days, before anybody has said otherwise', async () => {
    await unlock();
    expect((await call('GET', '/settings')).json['trash']).toEqual({ autoEmpty: true, days: 30 });
  });

  it('refuses a number of days out of range rather than clamping it', async () => {
    for (const days of [0, 366, 1.5, -1]) {
      expect((await call('PATCH', '/settings', { trash: { days } })).status).toBe(400);
    }
    expect((await call('GET', '/settings')).json['trash']).toEqual({ autoEmpty: true, days: 30 });
  });

  it('deletes what is past its days after the first change, never at unlock, and once a session', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });

    at(0);
    await unlock();
    const book = await makeBook('Old notebook');
    await makeEntry('In old notebook', book);
    const shelf = await makeBook('Shelf');
    const old = await makeEntry('Thirty-one days', shelf);
    const recent = await makeEntry('Twenty-nine days', shelf);
    const later = await makeEntry('Trashed later', shelf);

    await call('DELETE', `/entries/${old}`);
    await call('DELETE', `/notebooks/${book}`);
    at(2);
    await call('DELETE', `/entries/${recent}`);

    at(31);
    await unlock();
    await call('GET', '/entries');
    await call('GET', '/entries?deleted=true');
    await call('GET', '/settings');
    expect(await trashedTitles()).toEqual(['In old notebook', 'Thirty-one days', 'Twenty-nine days']);
    expect(await trashedBooks()).toEqual(['Old notebook']);

    await call('DELETE', `/entries/${later}`);
    expect(await trashedTitles()).toEqual(['Trashed later', 'Twenty-nine days']);
    expect(await trashedBooks()).toEqual([]);

    at(33);
    await makeEntry('Another', shelf);
    expect(await trashedTitles()).toEqual(['Trashed later', 'Twenty-nine days']);

    await unlock();
    await makeEntry('And another', shelf);
    expect(await trashedTitles()).toEqual(['Trashed later']);
  });

  it('deletes nothing when switched off, and the switch is the first change', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    at(40);
    await unlock();
    expect((await call('PATCH', '/settings', { trash: { autoEmpty: false } })).status).toBe(200);
    at(400);
    await unlock();
    await makeEntry('Any change', (await makeBook('Elsewhere')) || '');
    expect(await trashedTitles()).toEqual(['Trashed later']);

    await call('PATCH', '/settings', { trash: { autoEmpty: true, days: 7 } });
    expect(await trashedTitles()).toEqual(['Trashed later']);
    await unlock();
    await makeBook('One more');
    expect(await trashedTitles()).toEqual([]);
  });
});

describe.skipIf(!addonBuilt)('a large delete, a batch at a time', () => {
  it('empties the trash in batches: each one whole, the notebook last, and the counts add up', async () => {
    await unlock();
    const book = await makeBook('Many');
    const inner = await makeBook('Within', book);
    for (const title of ['A', 'B', 'C']) await makeEntry(title, book);
    await makeEntry('D', inner);
    const home = await makeBook('Home');
    const alone = await makeEntry('Alone', home);
    await call('DELETE', `/entries/${alone}`);
    await call('DELETE', `/notebooks/${book}`);

    const first = await call('POST', '/trash/empty', { limit: 3 });
    expect(first.json).toEqual({ entries: 3, notebooks: 0, done: false });
    expect((await trashedTitles()).length).toBe(2);
    expect(await trashedBooks()).toEqual(['Many', 'Within']);

    const second = await call('POST', '/trash/empty', { limit: 3 });
    expect(second.json).toEqual({ entries: 2, notebooks: 2, done: true });
    expect(await trashedTitles()).toEqual([]);
    expect(await trashedBooks()).toEqual([]);
  });

  it('refuses a limit out of range', async () => {
    expect((await call('POST', '/trash/empty', { limit: 0 })).status).toBe(400);
    expect((await call('POST', '/trash/empty', { limit: 1001 })).status).toBe(400);
  });

  it('deletes one trashed notebook forever in batches, its entries first and its name with the last', async () => {
    await unlock();
    const book = await makeBook('Going');
    for (const title of ['One', 'Two', 'Three']) await makeEntry(title, book);
    await call('DELETE', `/notebooks/${book}`);

    expect((await call('POST', `/notebooks/${book}/purge`, { limit: 2 })).json).toEqual({ entries: 2, done: false });
    expect(await trashedBooks()).toEqual(['Going']);
    expect((await trashedTitles()).length).toBe(1);
    expect((await call('POST', `/notebooks/${book}/purge`, { limit: 2 })).json).toEqual({ entries: 1, done: true });
    expect(await trashedBooks()).toEqual([]);
    expect(await trashedTitles()).toEqual([]);
    expect((await call('POST', `/notebooks/${book}/purge`, { limit: 2 })).status).toBe(404);
  });
});

describe.skipIf(!addonBuilt)('removing a notebook, keeping what is in it', () => {
  const live = async () =>
    list<{ docId: string; title: string; parentId: string | null; role: string | null }>(
      (await call('GET', '/notebooks')).json.notebooks,
    );
  const entry = async (docId: string) =>
    (await call('GET', `/entries/${docId}`)).json as { notebookId?: string; updatedAt?: number; createdAt?: number };

  it('moves a nested notebook\'s notebooks and entries up into its parent, and nothing goes to the trash', async () => {
    await unlock();
    const top = await makeBook('Top');
    const middle = await makeBook('Middle', top);
    const lower = await makeBook('Lower', middle);
    const written = await makeEntry('Written', middle);
    const before = await entry(written);

    const moved = await call('POST', `/notebooks/${middle}/dissolve`);
    expect(moved.json).toEqual({ entries: 1, notebooks: 1, entriesTo: top });
    const books = await live();
    expect(books.some((n) => n.docId === middle)).toBe(false);
    expect(books.find((n) => n.docId === lower)?.parentId).toBe(top);
    const after = await entry(written);
    expect(after.notebookId).toBe(top);
    expect(after.createdAt).toBe(before.createdAt);
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(await trashedBooks()).not.toContain('Middle');
  });

  it('sends a top-level notebook\'s own entries to Uncategorised and its notebooks to the top, names unchanged', async () => {
    await unlock();
    await makeBook('Journal');
    const dated = await makeBook('Imported from Joplin 26 Oct 2026, 12:40:05');
    const journal = await makeBook('Journal', dated);
    const loose = await makeEntry('Loose', dated);
    const filed = await makeEntry('Filed', journal);

    const moved = await call('POST', `/notebooks/${dated}/dissolve`);
    expect(moved.status).toBe(200);
    const books = await live();
    const shelter = books.find((n) => n.role === 'uncategorised');
    expect(shelter).toBeDefined();
    expect(moved.json).toEqual({ entries: 1, notebooks: 1, entriesTo: shelter!.docId });
    expect((await entry(loose)).notebookId).toBe(shelter!.docId);
    expect((await entry(filed)).notebookId).toBe(journal);
    expect(books.find((n) => n.docId === journal)?.parentId).toBeNull();
    expect(books.filter((n) => n.title === 'Journal').length).toBeGreaterThan(1);
    expect(books.some((n) => n.docId === dated)).toBe(false);
  });

  it('refuses Uncategorised itself, and a notebook that is not there', async () => {
    const shelter = (await live()).find((n) => n.role === 'uncategorised')!;
    const refused = await call('POST', `/notebooks/${shelter.docId}/dissolve`);
    expect(refused.status).toBe(409);
    expect(refused.json.error?.code).toBe('NOTEBOOK_REFUSED');
    expect((await call('POST', `/notebooks/${'0'.repeat(32)}/dissolve`)).status).not.toBe(200);
  });
});
