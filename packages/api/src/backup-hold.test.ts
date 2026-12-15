import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildOpenApiDocument } from '@wrenmi/api-contract';
import { utf8 } from '@wrenmi/core';

import { SESSION_HEADER, buildRoutes } from './routes.js';
import { startApiServer, type ApiServer } from './server.js';
import { socketPathFor } from './socket.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const ready = existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'));
const PASSWORD = 'the password to this journal';

let server: ApiServer;
let sessions: VaultSessionManager;
let socketPath = '';
let workspace = '';
let session = '';
let path = '';

interface Reply {
  readonly status: number;
  readonly json: Record<string, unknown> & { error?: { code: string } };
}

function call(method: string, route: string, body?: unknown, handle = session): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
    const headers: Record<string, string> = {};
    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(payload.byteLength);
    }
    if (handle !== '') headers[SESSION_HEADER] = handle;
    const req = request({ socketPath, path: `/api/v1${route}`, method, headers }, (res) => {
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

const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

async function unlock(): Promise<void> {
  const reply = await call('POST', '/vault/unlock', { path, password: PASSWORD }, '');
  session = reply.json['session'] as string;
}

const lastAt = async (): Promise<unknown> => ((await call('GET', '/settings')).json['backup'] as { lastAt: unknown }).lastAt;

beforeAll(async () => {
  if (!ready) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'backup-hold-'));
  socketPath = socketPathFor(`wj-test-backup-hold-${String(process.pid)}`);
  path = join(workspace, 'container');
  writeFileSync(path, createContainer(randomBytes, { regionBytes: 512 * 1024 }).bytes);
  const argon2id = await loadArgon2id();
  await createVault({ path, slot: 0, password: utf8(PASSWORD), argon2id, randomBytes });
  sessions = new VaultSessionManager(argon2id, { deviceIdPath: join(workspace, 'device') });
  server = await startApiServer(buildRoutes(sessions), { socketPath });
}, 600_000);

afterAll(async () => {
  if (server !== undefined) await server.close();
  if (sessions !== undefined) await sessions.lock();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!ready)('a backup with the journal open', () => {
  it('refuses every write while held, at the routes and in SQLite itself, and lets them go after', async () => {
    await unlock();
    const notebookId = ((await call('POST', '/notebooks', { title: 'Kept', parentId: null })).json as { docId: string }).docId;
    expect((await call('POST', '/vault/backup/hold')).status).toBe(204);
    expect(sessions.isHoldingForBackup).toBe(true);

    expect((await call('POST', '/entries', { title: 'During', body: 'x', notebookId })).json.error?.code).toBe('BACKUP_RUNNING');
    expect((await call('PATCH', '/settings', { documentExport: { ask: false } })).json.error?.code).toBe('BACKUP_RUNNING');
    expect((await call('POST', '/vault/backup/hold')).json.error?.code).toBe('BACKUP_RUNNING');
    expect((await call('GET', '/entries')).status).toBe(200);
    expect(() => sessions.require(session).create({ title: 'Behind the routes', bodyState: new Uint8Array(0), tags: [], notebookId: Buffer.from(notebookId, 'hex') })).toThrow();

    expect((await call('POST', '/vault/backup/release', { copied: false })).status).toBe(204);
    expect(sessions.isHoldingForBackup).toBe(false);
    expect((await call('POST', '/entries', { title: 'After', body: 'x', notebookId })).status).toBe(201);
    expect(await lastAt()).toBeNull();
  }, 120_000);

  it('refuses every route that is not a read, a lock or the release, whatever it is', async () => {
    const document = buildOpenApiDocument() as { paths: Record<string, Record<string, unknown>> };
    const answered = new Set(['post /api/v1/vault/backup/release', 'post /api/v1/vault/lock']);
    const writing = Object.entries(document.paths).flatMap(([route, methods]) =>
      Object.keys(methods)
        .filter((m) => m !== 'get' && !answered.has(`${m} ${route}`))
        .map((m) => ({ method: m.toUpperCase(), route: route.replace(/^\/api\/v1/u, '').replace(/\{[^}]+\}/gu, '0'.repeat(32)) })),
    );
    expect(writing.length).toBeGreaterThan(40);
    expect((await call('POST', '/vault/backup/hold')).status).toBe(204);
    try {
      for (const { method, route } of writing) {
        const reply = await call(method, route, {});
        expect(reply.json.error?.code, `${method} ${route}`).toBe('BACKUP_RUNNING');
      }
    } finally {
      await call('POST', '/vault/backup/release', { copied: false });
    }
  }, 120_000);

  it('dates a whole copy in the journal once writes go again, and keeps the last three', async () => {
    const times: number[] = [];
    const fingerprints: string[] = [];
    for (let n = 0; n < 4; n += 1) {
      const before = Date.now();
      expect((await call('POST', '/vault/backup/hold')).status).toBe(204);
      const fingerprint = String(n).repeat(64);
      expect((await call('POST', '/vault/backup/release', { copied: true, fingerprint })).status).toBe(204);
      const at = (await lastAt()) as number;
      expect(at).toBeGreaterThanOrEqual(before);
      times.unshift(at);
      fingerprints.unshift(fingerprint);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const recent = ((await call('GET', '/settings')).json['backup'] as { recent: unknown }).recent;
    expect(recent).toEqual(times.slice(0, 3).map((at, i) => ({ at, fingerprint: fingerprints[i] })));
    expect((await call('POST', '/vault/backup/release', { copied: true, fingerprint: 'not one' })).status).toBe(400);
  }, 120_000);

  it('lets a lock through while held, and the journal opens and writes afterwards', async () => {
    expect((await call('POST', '/vault/backup/hold')).status).toBe(204);
    expect((await call('POST', '/vault/lock')).status).toBeLessThan(300);
    expect(sessions.isHoldingForBackup).toBe(false);
    await unlock();
    expect((await call('PATCH', '/settings', { documentExport: { ask: false } })).status).toBe(200);
  }, 120_000);
});
