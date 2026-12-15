import { request } from 'node:http';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SESSION_HEADER, buildRoutes } from './routes.js';
import { keyService } from './security-keys.js';
import { startApiServer, type ApiServer } from './server.js';
import { socketPathFor } from './socket.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const release = join(here, '..', '..', 'container', 'build', 'Release');
const ready = ['wrenmi_vfs.node', 'wrenmi_fido2_test.node'].every((f) => existsSync(join(release, f)));

const FIXTURE = 'wrenmi-test-vault-do-not-use-for-real-data';

let server: ApiServer;
let sessions: VaultSessionManager;
let socketPath = '';
let workspace = '';
let session = '';
let keys: Awaited<ReturnType<typeof import('@wrenmi/container/testing').loadVirtualKeys>>;
let keyPath = '';

interface Reply {
  readonly status: number;
  readonly json: Record<string, unknown> & { error?: { code: string } };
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

async function unlock(path: string, password: string, keyPin?: string): Promise<Reply> {
  const reply = await call('POST', '/vault/unlock', { path, password, useKey: true, ...(keyPin === undefined ? {} : { keyPin }) }, '');
  if (typeof reply.json['session'] === 'string') session = reply.json['session'];
  return reply;
}

const keysOf = async (): Promise<unknown[]> => (await call('GET', '/vault/keys')).json['keys'] as unknown[];

beforeAll(async () => {
  if (!ready) return;
  const { loadArgon2id } = await import('@wrenmi/container');
  const { loadVirtualKeys } = await import('@wrenmi/container/testing');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'security-keys-fixture-'));
  socketPath = socketPathFor(`wj-test-security-keys-fixture-${String(process.pid)}`);
  keys = loadVirtualKeys();
  keyPath = keys.create('api', {});
  sessions = new VaultSessionManager(await loadArgon2id(), {
    deviceIdPath: join(workspace, 'device'),
    keys: keyService(keys.fido2, keyPath),
  });
  server = await startApiServer(buildRoutes(sessions), { socketPath });
}, 600_000);

afterAll(async () => {
  if (server !== undefined) await server.close();
  if (sessions !== undefined) await sessions.lock();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!ready)('a security key on a journal from an older build', () => {
  it('keeps a key added to a journal from an older build through the lock that upgrades it', async () => {
    const path = join(workspace, 'older');
    copyFileSync(join(here, '..', '..', '..', 'fixtures', 'test-vault'), path);
    keys.create('api', {});
    expect((await unlock(path, FIXTURE)).status).toBe(200);
    expect((await call('POST', '/vault/keys', { password: FIXTURE })).status).toBe(200);
    await call('POST', '/vault/lock');
    expect((await unlock(path, FIXTURE)).status).toBe(200);
    expect(await keysOf()).toHaveLength(1);
    await call('POST', '/vault/lock');
  }, 120_000);

});
