import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
const PIN = '135790';

let server: ApiServer;
let sessions: VaultSessionManager;
let socketPath = '';
let workspace = '';
let keys: Awaited<ReturnType<typeof import('@wrenmi/container/testing').loadVirtualKeys>>;
let made = 0;

interface Reply {
  readonly status: number;
  readonly json: Record<string, unknown> & { error?: { code: string } };
}

function call(method: string, path: string, body?: unknown, handle = ''): Promise<Reply> {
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

const place = (): string => join(workspace, `container-${String((made += 1))}`);

async function opens(body: Record<string, unknown>): Promise<{ status: number; keys: { name?: string; addedAt: number }[]; words: boolean }> {
  const opened = await call('POST', '/vault/unlock', body);
  if (opened.status !== 200) return { status: opened.status, keys: [], words: false };
  const session = opened.json['session'] as string;
  const listed = (await call('GET', '/vault/keys', undefined, session)).json as { keys: { name?: string; addedAt: number }[]; recoveryWords: boolean };
  await call('POST', '/vault/lock', undefined, session);
  return { status: 200, keys: listed.keys, words: listed.recoveryWords };
}

beforeAll(async () => {
  if (!ready) return;
  const { loadArgon2id } = await import('@wrenmi/container');
  const { loadVirtualKeys } = await import('@wrenmi/container/testing');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'creation-keys-'));
  socketPath = socketPathFor(`wj-test-creation-keys-${String(process.pid)}`);
  keys = loadVirtualKeys();
  const keyPath = keys.create('api', { pin: PIN, alwaysUv: true });
  sessions = new VaultSessionManager(await loadArgon2id(), { deviceIdPath: join(workspace, 'device'), keys: keyService(keys.fido2, keyPath) });
  server = await startApiServer(buildRoutes(sessions), { socketPath });
}, 600_000);

afterAll(async () => {
  if (server !== undefined) await server.close();
  if (sessions !== undefined) await sessions.lock();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!ready)('keys and recovery words planned before the container exists', () => {
  it('makes journals with different keys, a name, and recovery words, asking the keys nothing at creation', async () => {
    const path = place();
    expect((await call('POST', '/vault/create/draft')).status).toBe(204);
    keys.create('api', { pin: PIN, alwaysUv: true });
    expect((await call('POST', '/vault/create/draft/key', { journal: 1, keyPin: PIN })).status).toBe(204);
    keys.create('api', { pin: PIN, alwaysUv: true });
    expect((await call('POST', '/vault/create/draft/key', { journal: 0, keyPin: PIN })).status).toBe(204);
    const touches = keys.state('api').touches;

    const created = await call('POST', '/vault/create', {
      path,
      presetId: 'text-only',
      passwords: ['first journal', 'second journal', 'third journal'],
      withKey: [true, true, false],
      keyNames: ['Office', null, null],
      recoveryWords: [false, false, true],
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    expect(keys.state('api').touches).toBe(touches);
    const words = created.json['recoveryWords'] as (string | null)[];
    expect(words[0]).toBeNull();
    expect(words[1]).toBeNull();
    expect(words[2]!.split(' ')).toHaveLength(24);

    expect(await opens({ path, password: 'first journal', useKey: true, keyPin: PIN })).toMatchObject({ status: 200, keys: [{ name: 'Office' }], words: false });
    expect((await opens({ path, password: 'first journal' })).status).toBe(401);
    expect((await opens({ path, password: 'second journal', useKey: true, keyPin: PIN })).status).toBe(401);
    expect(await opens({ path, password: 'third journal' })).toMatchObject({ status: 200, keys: [], words: true });
    expect((await opens({ path, recoveryWords: words[2] })).status).toBe(200);
  }, 600_000);

  it('puts one key on two journals', async () => {
    const path = place();
    keys.create('api', { pin: PIN, alwaysUv: true });
    expect((await call('POST', '/vault/create/draft')).status).toBe(204);
    expect((await call('POST', '/vault/create/draft/key', { journal: 0, keyPin: PIN })).status).toBe(204);
    expect((await call('POST', '/vault/create/draft/key', { journal: 1, keyPin: PIN })).status).toBe(204);
    const created = await call('POST', '/vault/create', { path, presetId: 'text-only', passwords: ['one', 'two'], withKey: [true, true] });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    expect(created.json['recoveryWords']).toBeUndefined();
    const one = await opens({ path, password: 'one', useKey: true, keyPin: PIN });
    const two = await opens({ path, password: 'two', useKey: true, keyPin: PIN });
    expect(one.status).toBe(200);
    expect(two.status).toBe(200);
    expect(one.keys).toHaveLength(1);
    expect(two.keys.map((key) => key.addedAt)).toEqual(one.keys.map((key) => key.addedAt));
  }, 600_000);

  it('keeps nothing of a plan that was left, on the key or anywhere: a creation asking for its key is refused', async () => {
    keys.create('api', { pin: PIN, alwaysUv: true });
    expect((await call('POST', '/vault/create/draft')).status).toBe(204);
    expect((await call('POST', '/vault/create/draft/key', { journal: 0, keyPin: PIN })).status).toBe(204);
    expect((await call('POST', '/vault/create/draft/discard')).status).toBe(204);
    expect(keys.state('api').residentCredentials).toBe(0);
    const path = place();
    const refused = await call('POST', '/vault/create', { path, presetId: 'text-only', passwords: ['x'], withKey: [true] });
    expect(refused.json.error?.code).toBe('INVALID_REQUEST');
    expect(existsSync(path)).toBe(false);
    expect((await call('POST', '/vault/create/draft')).status).toBe(204);
    expect((await call('POST', '/vault/create/draft/key', { journal: 0, keyPin: PIN })).status).toBe(204);
    expect((await call('POST', '/vault/create/draft/key/remove', { journal: 0 })).status).toBe(204);
    expect((await call('POST', '/vault/create', { path, presetId: 'text-only', passwords: ['x'], withKey: [true] })).json.error?.code).toBe('INVALID_REQUEST');
    await call('POST', '/vault/create/draft/discard');
  }, 600_000);

  it('seals a journal with the recovery words shown while it was planned, and does not give them back again', async () => {
    const path = place();
    expect((await call('POST', '/vault/create/draft')).status).toBe(204);
    const first = await call('POST', '/vault/create/draft/words', { journal: 1 });
    expect(first.status).toBe(200);
    const shown = (await call('POST', '/vault/create/draft/words', { journal: 1 })).json['words'] as string;
    expect(shown).not.toBe(first.json['words']);
    expect(shown.split(' ')).toHaveLength(24);

    const created = await call('POST', '/vault/create', {
      path,
      presetId: 'text-only',
      passwords: ['planned words'],
      recoveryWords: [true],
      wordsFrom: [1],
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    expect(created.json['recoveryWords']).toBeUndefined();
    expect((await opens({ path, recoveryWords: shown })).status).toBe(200);
    expect((await opens({ path, recoveryWords: first.json['words'] })).status).toBe(401);
  }, 600_000);

  it('refuses a creation naming words that were dropped from the plan, or left with it', async () => {
    const path = place();
    expect((await call('POST', '/vault/create/draft')).status).toBe(204);
    expect((await call('POST', '/vault/create/draft/words', { journal: 0 })).status).toBe(200);
    expect((await call('POST', '/vault/create/draft/words/remove', { journal: 0 })).status).toBe(204);
    const asked = { path, presetId: 'text-only', passwords: ['x'], recoveryWords: [true], wordsFrom: [0] };
    expect((await call('POST', '/vault/create', asked)).json.error?.code).toBe('INVALID_REQUEST');
    expect((await call('POST', '/vault/create/draft/words', { journal: 0 })).status).toBe(200);
    expect((await call('POST', '/vault/create/draft/discard')).status).toBe(204);
    expect((await call('POST', '/vault/create', asked)).json.error?.code).toBe('INVALID_REQUEST');
    expect(existsSync(path)).toBe(false);
  }, 600_000);
});
