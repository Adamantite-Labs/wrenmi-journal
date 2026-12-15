import { createHash, randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Argon2idFn } from '@wrenmi/core';
import { SCHEMA_VERSION, isReadStatement, readOnlyDriver, type SqlDriver } from '@wrenmi/db';

import { READ_ONLY_ROUTES, SESSION_HEADER, buildRoutes } from './routes.js';
import type { Router } from './router.js';
import { startApiServer, type ApiServer } from './server.js';
import { socketPathFor } from './socket.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'));
const PASSWORD = 'an old copy on a stick';
const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

let argon2id: Argon2idFn;
let sessions: VaultSessionManager;
let router: Router;
let server: ApiServer;
let socketPath = '';
let workspace = '';
let containerPath = '';
let session = '';
let docId = '';
let blobId = '';
let notebookId = '';

interface Reply {
  readonly status: number;
  readonly json: Record<string, unknown> & { readonly error?: { readonly code: string; readonly message: string } };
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
        let json: Reply['json'];
        try {
          json = (text === '' ? {} : JSON.parse(text)) as Reply['json'];
        } catch {
          json = { raw: text };
        }
        resolve({ status: res.statusCode ?? 0, json });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

async function inJournal<T>(run: (db: SqlDriver) => T): Promise<T> {
  const { acquireContainerLock, openVault } = await import('@wrenmi/container');
  const held = acquireContainerLock(containerPath);
  if (held === null) throw new Error('the container is held');
  try {
    const vault = await openVault({ path: containerPath, password: new TextEncoder().encode(PASSWORD), argon2id, randomBytes });
    if (vault === null) throw new Error('the journal did not open');
    try {
      return run(vault.db as unknown as SqlDriver);
    } finally {
      await vault.close();
    }
  } finally {
    held.release();
  }
}

function everything(db: SqlDriver): { digest: string; rows: number } {
  const hash = createHash('sha256');
  let rows = 0;
  hash.update(`user_version=${String(db.query('PRAGMA user_version')[0]?.[0])}\n`);
  const tables = db.query("SELECT name, sql FROM sqlite_master ORDER BY type, name").map((r) => [String(r[0]), String(r[1])] as const);
  for (const [name, sql] of tables) {
    hash.update(`${name}:${sql}\n`);
    if (!/^CREATE TABLE/i.test(sql)) continue;
    const lines = db
      .query(`SELECT * FROM "${name}"`)
      .map((row) => row.map((value) => (value instanceof Uint8Array ? Buffer.from(value).toString('hex') : `${typeof value}:${String(value)}`)).join('|'))
      .sort();
    rows += lines.length;
    for (const line of lines) hash.update(`${line}\n`);
  }
  return { digest: hash.digest('hex'), rows };
}

const toBase64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'read-only-'));
  containerPath = join(workspace, 'container');
  socketPath = socketPathFor(`wj-test-read-only-${String(process.pid)}`);
  writeFileSync(containerPath, createContainer(randomBytes, { regionBytes: 512 * 1024 }).bytes);
  argon2id = await loadArgon2id();
  await createVault({ path: containerPath, slot: 1, password: new TextEncoder().encode(PASSWORD), argon2id, randomBytes });
  sessions = new VaultSessionManager(argon2id, { appVersion: '1.0.0' });
  router = buildRoutes(sessions);
  server = await startApiServer(router, { socketPath });

  session = String((await call('POST', '/vault/unlock', { path: containerPath, password: PASSWORD }, '')).json['session']);
  notebookId = String((await call('POST', '/notebooks', { title: 'Days', parentId: null })).json['docId']);
  docId = String((await call('POST', '/entries', { title: 'Before the update', body: 'Words from the older days.', tags: ['kept'], notebookId })).json['docId']);
  blobId = String((await call('POST', '/attachments', { mediaType: 'text/plain', data: toBase64('a file on it') })).json['blobId']);
  await call('POST', '/vault/lock');
  session = '';

  await inJournal((db) => {
    db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', ['read_floor', new TextEncoder().encode('1')]);
    db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', ['write_floor', new TextEncoder().encode(String(SCHEMA_VERSION + 1))]);
    db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', ['write_floor_by', new TextEncoder().encode('1.2.0')]);
    db.exec(`PRAGMA user_version = ${String(SCHEMA_VERSION + 1)}`);
  });
}, 300_000);

afterAll(async () => {
  if (server !== undefined) await server.close();
  if (sessions !== undefined) await sessions.lock();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('a journal open read-only', () => {
  it('is not changed by any route, while it reads, verifies and exports', async () => {
    const before = await inJournal(everything);
    expect(before.rows).toBeGreaterThan(5);

    const opened = await call('POST', '/vault/unlock', { path: containerPath, password: PASSWORD }, '');
    expect(opened.status).toBe(200);
    expect(opened.json['readOnly']).toBe(true);
    session = String(opened.json['session']);
    expect((await call('GET', '/vault/status')).json).toEqual({ status: 'unlocked', readOnly: true, thisVersion: '1.0.0', needsVersion: '1.2.0' });

    const entry = await call('GET', `/entries/${docId}`);
    expect(entry.status).toBe(200);
    expect(entry.json['title']).toBe('Before the update');
    expect((await call('GET', `/attachments/${blobId}`)).status).toBe(200);
    expect((await call('GET', '/entries/search?q=older')).status).toBe(200);
    const verified = await call('POST', '/vault/verify');
    expect(verified.status).toBe(200);

    const out = join(workspace, 'export.zip');
    const exported = await call('POST', '/vault/export', { password: PASSWORD, destination: out, format: 'markdown', encrypted: false, acknowledgedPlaintext: true });
    expect(exported.status, JSON.stringify(exported.json)).toBe(200);
    expect(statSync(out).size).toBeGreaterThan(0);

    const fill = (pattern: string): string =>
      pattern
        .replace(':docId', docId)
        .replace(':blobId', blobId)
        .replace(/:[A-Za-z]+/g, '0'.repeat(32));
    expect((await call('POST', '/vault/backup/hold')).status).toBe(204);
    expect((await call('POST', '/vault/backup/release', { copied: true })).status).toBe(204);
    expect(((await call('GET', '/settings')).json['backup'] as { lastAt: unknown }).lastAt).toBeNull();

    const failures: string[] = [];
    for (const route of router.routes) {
      const asked = `${route.method} ${route.pattern}`;
      if (asked === 'POST /vault/lock' || asked === 'POST /vault/unlock') continue;
      if (asked === 'POST /vault/backup/hold' || asked === 'POST /vault/backup/release') continue;
      const reply = await call(route.method, fill(route.pattern), route.method === 'GET' ? undefined : {});
      const allowed = route.method === 'GET' || READ_ONLY_ROUTES.has(asked);
      if (!allowed && (reply.status !== 409 || reply.json.error?.code !== 'READ_ONLY')) failures.push(`${asked} was not refused: ${String(reply.status)}`);
      if (allowed && reply.status >= 500) failures.push(`${asked} failed: ${String(reply.status)} ${JSON.stringify(reply.json)}`);
    }
    expect(failures).toEqual([]);

    await expect(sessions.rotate(session, new TextEncoder().encode(PASSWORD))).rejects.toMatchObject({ code: 'READ_ONLY' });
    await expect(sessions.changePassword(session, new TextEncoder().encode(PASSWORD), new TextEncoder().encode('another'))).rejects.toMatchObject({ code: 'READ_ONLY' });
    expect(() => sessions.compact(session)).toThrow(expect.objectContaining({ code: 'READ_ONLY' }) as Error);
    await expect(sessions.destroy(session, new TextEncoder().encode(PASSWORD))).rejects.toMatchObject({ code: 'READ_ONLY' });
    await expect(sessions.resize(session)).rejects.toMatchObject({ code: 'READ_ONLY' });
    expect(() => sessions.emptyTrash(session)).toThrow(expect.objectContaining({ code: 'READ_ONLY' }) as Error);
    expect(sessions.afterRequest()).toBeNull();

    await call('POST', '/vault/lock');
    session = '';
    const after = await inJournal(everything);
    expect(after).toEqual(before);
  }, 600_000);
  it('is refused by SQLite itself under query_only, past the driver', async () => {
    const before = await inJournal(everything);
    const refused = await inJournal((raw) => {
      readOnlyDriver(raw);
      const tries: [string, () => unknown][] = [
        ['insert', () => raw.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', ['x', new Uint8Array(1)])],
        ['delete', () => raw.run('DELETE FROM meta')],
        ['drop', () => raw.exec('DROP TABLE meta')],
      ];
      return tries.filter(([, attempt]) => {
        try {
          attempt();
          return true;
        } catch {
          return false;
        }
      }).map(([name]) => name);
    });
    expect(refused).toEqual([]);
    expect(await inJournal(everything)).toEqual(before);
  }, 300_000);
});

describe('the read-only driver', () => {
  it('tells a read from anything else', () => {
    for (const read of [
      'SELECT * FROM entries',
      'select value from meta where key = ?',
      "SELECT 'DELETE FROM x' AS words",
      'WITH t AS (SELECT 1) SELECT * FROM t',
      'PRAGMA user_version',
      'PRAGMA table_info(entries)',
      'SELECT 1; ',
    ]) {
      expect(isReadStatement(read), read).toBe(true);
    }
    for (const write of [
      'INSERT INTO meta VALUES (1, 2)',
      'UPDATE entries SET title = 1',
      'DELETE FROM entries',
      'REPLACE INTO meta VALUES (1, 2)',
      'WITH t AS (SELECT 1) INSERT INTO meta SELECT * FROM t',
      'SELECT 1; DELETE FROM entries',
      'PRAGMA query_only = OFF',
      'PRAGMA query_only(0)',
      'PRAGMA user_version = 3',
      'PRAGMA wal_checkpoint',
      'PRAGMA writable_schema',
      'ATTACH DATABASE x AS y',
      'VACUUM',
      'CREATE TABLE x (y)',
      'DROP TABLE entries',
      'SELECT 1 /* ; */ ; DROP TABLE entries',
      '',
    ]) {
      expect(isReadStatement(write), write).toBe(false);
    }
  });

  it('refuses every write, and sets query_only under itself', () => {
    const seen: string[] = [];
    let queryOnly = 0;
    const raw: SqlDriver = {
      exec: (sql) => {
        seen.push(sql);
        if (sql === 'PRAGMA query_only = ON') queryOnly = 1;
      },
      query: (sql) => (sql === 'PRAGMA query_only' ? [[queryOnly]] : [[1]]),
      run: () => ({ changes: 1, lastInsertRowid: 1 }),
    };
    const db = readOnlyDriver(raw);
    expect(seen).toEqual(['PRAGMA query_only = ON']);
    expect(() => db.run('INSERT INTO meta VALUES (1, 2)')).toThrow(/read-only/);
    expect(() => db.run('SELECT 1')).toThrow(/read-only/);
    expect(() => db.exec('PRAGMA query_only = OFF')).toThrow(/read-only/);
    expect(() => db.exec('DELETE FROM entries')).toThrow(/read-only/);
    expect(() => db.query('PRAGMA query_only = OFF')).toThrow(/read-only/);
    expect(db.query('SELECT 1')).toEqual([[1]]);
    db.exec('BEGIN');
    db.exec('COMMIT');
    expect(Object.isFrozen(db)).toBe(true);
  });

  it('will not open over a database that did not take query_only', () => {
    const raw: SqlDriver = { exec: () => undefined, query: () => [[0]], run: () => ({ changes: 0, lastInsertRowid: 0 }) };
    expect(() => readOnlyDriver(raw)).toThrow(/query_only did not hold/);
  });
});
