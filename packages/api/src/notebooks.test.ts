import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as contract from '@wrenmi/api-contract';
import { MAX_NOTEBOOK_DEPTH as CONTRACT_DEPTH } from '@wrenmi/api-contract';
import * as db from '@wrenmi/db';
import { MAX_NOTEBOOK_DEPTH as DB_DEPTH } from '@wrenmi/db';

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
      position?: number | null;
    }[];
    readonly entries?: { docId: string; title: string; notebookId: string | null }[];
    readonly directEntries?: number;
    readonly totalEntries?: number;
    readonly descendants?: { docId: string; title: string; depth: number; entries: number }[];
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

const liveBooks = async () => (await call('GET', '/notebooks')).json.notebooks ?? [];
const trashedBooks = async () =>
  (await call('GET', '/notebooks?deleted=true')).json.notebooks ?? [];
const liveEntries = async () => (await call('GET', '/entries')).json.entries ?? [];
const trashedEntries = async () => (await call('GET', '/entries?deleted=true')).json.entries ?? [];

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');

  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'notebooks-api-'));
  containerPath = join(workspace, 'container');
  socketPath = socketPathFor(`wj-test-notebooks-${String(process.pid)}`);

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

describe('how deep the tree may go', () => {
  it('is one number: the contract states what the repository enforces', () => {
    expect(CONTRACT_DEPTH).toBe(DB_DEPTH);
    expect(DB_DEPTH).toBe(10);
  });
});

describe('how many pins a journal keeps', () => {
  it('is one set of numbers: the contract states what the repository enforces', () => {
    expect([contract.MAX_PINS, contract.MAX_PIN_GROUPS, contract.MAX_PIN_GROUP_NAME]).toEqual([
      db.MAX_PINS,
      db.MAX_PIN_GROUPS,
      db.MAX_PIN_GROUP_NAME,
    ]);
  });
});

describe.skipIf(!addonBuilt)('what a delete would take', () => {
  it('counts every entry beneath a child, at every depth', async () => {
    const top = await makeBook('Travel');
    const one = await makeBook('Child one', top);
    const two = await makeBook('Child two', one);
    const three = await makeBook('Child three', top);
    await makeEntry('direct a', top);
    await makeEntry('direct b', top);
    await makeEntry('direct c', top);
    await makeEntry('one a', one);
    await makeEntry('one b', one);
    await makeEntry('one c', one);
    await makeEntry('two a', two);
    await makeEntry('two b', two);

    const contents = await call('GET', `/notebooks/${top}/contents`);
    expect(contents.status).toBe(200);
    expect(contents.json.directEntries).toBe(3);
    expect(contents.json.totalEntries).toBe(8);
    expect(contents.json.descendants).toEqual([
      { docId: one, title: 'Child one', depth: 1, entries: 3 },
      { docId: two, title: 'Child two', depth: 2, entries: 2 },
      { docId: three, title: 'Child three', depth: 1, entries: 0 },
    ]);
  });

  it('counts nothing for a notebook with nothing in it', async () => {
    const empty = await makeBook('Empty');
    const contents = await call('GET', `/notebooks/${empty}/contents`);
    expect(contents.json.directEntries).toBe(0);
    expect(contents.json.totalEntries).toBe(0);
    expect(contents.json.descendants).toEqual([]);
  });

  it('leaves out an entry already in the trash, which a delete does not take', async () => {
    const book = await makeBook('Partly cleared');
    const kept = await makeEntry('kept', book);
    const gone = await makeEntry('gone', book);
    await call('DELETE', `/entries/${gone}`);

    const contents = await call('GET', `/notebooks/${book}/contents`);
    expect(contents.json.directEntries).toBe(1);
    expect(kept).not.toBe('');
  });
});

describe.skipIf(!addonBuilt)('the notebook trash over the wire', () => {
  it('lists a deleted notebook under deleted=true, and not in the journal', async () => {
    const top = await makeBook('Doomed');
    const child = await makeBook('Doomed child', top);
    const entry = await makeEntry('inside', child);

    const deleted = await call('DELETE', `/notebooks/${top}`);
    expect(deleted.status).toBe(204);

    const live = (await liveBooks()).map((n) => n.docId);
    expect(live).not.toContain(top);
    expect(live).not.toContain(child);

    const trashed = (await trashedBooks()).map((n) => n.docId);
    expect(trashed).toContain(top);
    expect(trashed).toContain(child);

    const inTrash = (await trashedEntries()).find((e) => e.docId === entry);
    expect(inTrash?.notebookId).toBe(child);
  });

  it('restores the notebook, its subtree and its entries', async () => {
    const top = await makeBook('Returning');
    const child = await makeBook('Returning child', top);
    const entry = await makeEntry('comes back', child);
    await call('DELETE', `/notebooks/${top}`);

    const restored = await call('POST', `/notebooks/${top}/restore`);
    expect(restored.status).toBe(204);

    const live = (await liveBooks()).map((n) => n.docId);
    expect(live).toContain(top);
    expect(live).toContain(child);
    expect((await liveEntries()).map((e) => e.docId)).toContain(entry);
  });

  it('brings back the ancestors a restored child needs', async () => {
    const top = await makeBook('Outer');
    const child = await makeBook('Inner', top);
    await call('DELETE', `/notebooks/${top}`);

    await call('POST', `/notebooks/${child}/restore`);
    const live = (await liveBooks()).map((n) => n.docId);
    expect(live).toContain(child);
    expect(live).toContain(top);
  });

  it('leaves alone an entry the user trashed on its own', async () => {
    const book = await makeBook('Mixed');
    const swept = await makeEntry('swept', book);
    const mine = await makeEntry('mine', book);
    await call('DELETE', `/entries/${mine}`);
    await call('DELETE', `/notebooks/${book}`);
    await call('POST', `/notebooks/${book}/restore`);

    const live = (await liveEntries()).map((e) => e.docId);
    expect(live).toContain(swept);
    expect(live).not.toContain(mine);
  });

  it('destroys a trashed notebook and the entries that went with it', async () => {
    const book = await makeBook('For good');
    const entry = await makeEntry('for good', book);
    await call('DELETE', `/notebooks/${book}`);

    const destroyed = await call('DELETE', `/notebooks/${book}?permanent=true`);
    expect(destroyed.status).toBe(204);

    expect((await trashedBooks()).map((n) => n.docId)).not.toContain(book);
    expect((await trashedEntries()).map((e) => e.docId)).not.toContain(entry);
  });

  it('404s a permanent delete or a restore of something not in the trash', async () => {
    const live = await makeBook('Still here');
    expect((await call('DELETE', `/notebooks/${live}?permanent=true`)).status).toBe(404);
    expect((await call('POST', `/notebooks/${live}/restore`)).status).toBe(404);
  });
});

describe.skipIf(!addonBuilt)('an entry that comes back has somewhere to be', () => {
  it('restoring one entry out of a deleted notebook puts it in Uncategorised', async () => {
    const book = await makeBook('Went away');
    const entry = await makeEntry('came back alone', book);
    await call('DELETE', `/notebooks/${book}`);

    const restored = await call('POST', `/entries/${entry}/restore`);
    expect(restored.status).toBe(204);

    const live = await liveEntries();
    const back = live.find((e) => e.docId === entry);
    expect(back?.notebookId).not.toBeNull();

    const books = await liveBooks();
    const landed = books.find((n) => n.docId === back?.notebookId);
    expect(landed?.role).toBe('uncategorised');
    expect((await trashedBooks()).map((n) => n.docId)).toContain(book);
  });

  it('makes no such notebook when the entry still has a live one', async () => {
    const book = await makeBook('Still here too');
    const entry = await makeEntry('trashed on its own', book);
    await call('DELETE', `/entries/${entry}`);
    await call('POST', `/entries/${entry}/restore`);

    const live = await liveEntries();
    expect(live.find((e) => e.docId === entry)?.notebookId).toBe(book);
  });
});

describe.skipIf(!addonBuilt)('putting a notebook somewhere, in an order (2026-11-11)', () => {
  it('moves a notebook and orders its new siblings as sent, and refuses a cycle', async () => {
    const parent = await makeBook('Order parent');
    const first = await makeBook('Order first', parent);
    const second = await makeBook('Order second', parent);
    const mover = await makeBook('Order mover');

    const placed = await call('POST', `/notebooks/${mover}/place`, { parentId: parent, order: [second, mover, first] });
    expect(placed.status).toBe(204);
    const under = (await liveBooks())
      .filter((n) => n.parentId === parent)
      .sort((a, b) => (a.position ?? 99) - (b.position ?? 99))
      .map((n) => n.docId);
    expect(under).toEqual([second, mover, first]);

    const cycle = await call('POST', `/notebooks/${parent}/place`, { parentId: first, order: [parent] });
    expect(cycle.status).toBe(409);
    expect((await liveBooks()).find((n) => n.docId === parent)?.parentId).toBeNull();
  });
});
