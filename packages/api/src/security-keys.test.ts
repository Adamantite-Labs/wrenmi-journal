import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { phraseFor } from '@wrenmi/api-contract';
import { utf8 } from '@wrenmi/core';

import { SESSION_HEADER, buildRoutes } from './routes.js';
import { keyService, type KeyService } from './security-keys.js';
import { startApiServer, type ApiServer } from './server.js';
import { socketPathFor } from './socket.js';
import { NEW_KEY_CONFIRMATION_MS, VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const release = join(here, '..', '..', 'container', 'build', 'Release');
const ready = ['wrenmi_vfs.node', 'wrenmi_fido2_test.node'].every((f) => existsSync(join(release, f)));

const MINE = 'the password to my journal';
const CHANGED = 'the password I use from now on';
const PIN = '135790';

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

const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

async function freshJournal(name: string, rotatable = false): Promise<string> {
  const { createContainer, createVault } = await import('@wrenmi/container');
  const { loadArgon2id } = await import('@wrenmi/container');
  const path = join(workspace, name);
  writeFileSync(path, createContainer(randomBytes, { regionBytes: (rotatable ? 2 : 1) * 512 * 1024 }).bytes);
  await createVault({ path, slot: 1, password: utf8(MINE), argon2id: await loadArgon2id(), randomBytes });
  return path;
}

async function unlock(path: string, password: string): Promise<Reply> {
  const reply = await call('POST', '/vault/unlock', { path, password }, '');
  if (typeof reply.json['session'] === 'string') session = reply.json['session'];
  return reply;
}

async function withKey(path: string, password: string, keyPin?: string): Promise<Reply> {
  const reply = await call('POST', '/vault/unlock', { path, password, useKey: true, ...(keyPin === undefined ? {} : { keyPin }) }, '');
  if (typeof reply.json['session'] === 'string') session = reply.json['session'];
  return reply;
}

async function plan(journals: number[], keyPin?: string): Promise<void> {
  expect((await call('POST', '/vault/create/draft', undefined, '')).status).toBe(204);
  for (const journal of journals) {
    const set = await call('POST', '/vault/create/draft/key', { journal, ...(keyPin === undefined ? {} : { keyPin }) }, '');
    expect(set.status, JSON.stringify(set.json)).toBe(204);
  }
}

const keysOf = async (): Promise<unknown[]> => (await call('GET', '/vault/keys')).json['keys'] as unknown[];

beforeAll(async () => {
  if (!ready) return;
  const { loadArgon2id } = await import('@wrenmi/container');
  const { loadVirtualKeys } = await import('@wrenmi/container/testing');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'security-keys-'));
  socketPath = socketPathFor(`wj-test-security-keys-${String(process.pid)}`);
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

describe.skipIf(!ready)("a journal's security keys, through the API", () => {
  it('adds the key plugged in, keeps it through a lock, a password change and a reset, and removes it', async () => {
    const path = await freshJournal('journal');
    keys.create('api', {});
    expect((await unlock(path, MINE)).status).toBe(200);

    const before = await call('GET', '/vault/keys');
    expect(before.json).toMatchObject({ keys: [], present: { pinSet: false } });

    expect((await call('POST', '/vault/keys', { password: 'not it' })).status).toBe(401);
    const added = await call('POST', '/vault/keys', { password: MINE });
    expect(added.status).toBe(200);
    expect(added.json['keys']).toHaveLength(1);
    expect(keys.state('api').residentCredentials).toBe(0);

    expect((await call('POST', '/vault/keys', { password: MINE })).json.error?.code).toBe('CONFIRM_KEY_AGAIN');
    expect((await call('POST', '/vault/verify-password', { password: MINE, forNewKey: true })).status).toBe(204);
    const twice = await call('POST', '/vault/keys', { password: MINE });
    expect(twice.json.error?.code).toBe('KEY_ALREADY_ADDED');

    await call('POST', '/vault/lock');
    expect((await withKey(path, MINE)).status).toBe(200);
    expect(await keysOf()).toHaveLength(1);

    expect((await call('POST', '/vault/password', { currentPassword: MINE, newPassword: CHANGED })).status).toBe(204);
    await call('POST', '/vault/lock');
    expect((await withKey(path, CHANGED)).status).toBe(200);
    expect(await keysOf()).toHaveLength(1);

    const reset = await call('POST', '/vault/destroy', { password: CHANGED, phrase: phraseFor(false), acknowledged: true });
    expect(reset.json).toMatchObject({ erased: false, keysKept: 1 });
    expect((await withKey(path, CHANGED)).status).toBe(200);
    const [kept] = (await keysOf()) as { id: number }[];
    expect(kept).toBeDefined();

    const removed = await call('POST', '/vault/keys/remove', { password: CHANGED, id: kept!.id });
    expect(removed.json).toMatchObject({ keys: [], passwordAdded: true });
    await call('POST', '/vault/lock');
  }, 120_000);

  it('keeps a key’s name inside the journal: through a lock and a password change, and gone with the key', async () => {
    const path = await freshJournal('named');
    keys.create('api', {});
    expect((await unlock(path, MINE)).status).toBe(200);
    const added = await call('POST', '/vault/keys', { password: MINE, name: '  Office ' });
    expect(added.json['keys']).toMatchObject([{ name: 'Office' }]);

    await call('POST', '/vault/lock');
    expect((await withKey(path, MINE)).status).toBe(200);
    const [key] = (await keysOf()) as { id: number; name?: string }[];
    expect(key?.name).toBe('Office');

    const renamed = await call('POST', '/vault/keys/name', { id: key!.id, name: 'Safe at home' });
    expect(renamed.json['keys']).toMatchObject([{ name: 'Safe at home' }]);
    expect((await call('POST', '/vault/password', { currentPassword: MINE, newPassword: CHANGED })).status).toBe(204);
    expect(await keysOf()).toMatchObject([{ name: 'Safe at home' }]);

    expect((await call('POST', '/vault/keys/name', { id: key!.id, name: '' })).json['keys']).toEqual([expect.not.objectContaining({ name: expect.anything() })]);
    expect((await call('POST', '/vault/keys/name', { id: 7, name: 'Nobody' })).status).toBe(404);

    await call('POST', '/vault/keys/name', { id: key!.id, name: 'Office' });
    await call('POST', '/vault/keys/remove', { password: CHANGED, id: key!.id });
    await call('POST', '/vault/keys', { password: CHANGED });
    expect(await keysOf()).toEqual([expect.not.objectContaining({ name: expect.anything() })]);
    await call('POST', '/vault/lock');
  }, 120_000);

  it('opens a journal with a key only with that key: the password alone is the one refusal', async () => {
    const path = await freshJournal('key-needed');
    keys.create('api', {});
    expect((await unlock(path, MINE)).status).toBe(200);
    expect((await call('POST', '/vault/keys', { password: MINE })).status).toBe(200);
    await call('POST', '/vault/lock');

    expect((await unlock(path, MINE)).json.error?.code).toBe('INVALID_CREDENTIALS');
    const other = keyService(keys.fido2, 'virtual:unplugged');
    const keyless = new VaultSessionManager(sessions.argon2id, { deviceIdPath: join(workspace, 'device-2'), keys: other });
    await expect(keyless.unlock(path, utf8(MINE), undefined, undefined, true)).rejects.toMatchObject({ code: 'NO_KEY' });
    expect((await withKey(path, MINE)).status).toBe(200);
    await call('POST', '/vault/lock');
  }, 120_000);

  it('sets the key up first and asks for the journal password last, writing nothing until then', async () => {
    const path = await freshJournal('prepared');
    keys.create('api', { pin: PIN, alwaysUv: true });
    expect((await unlock(path, MINE)).status).toBe(200);

    expect((await call('POST', '/vault/keys/prepare', {})).json.error?.code).toBe('KEY_PIN_REQUIRED');
    expect((await call('POST', '/vault/keys/prepare', { keyPin: PIN })).status).toBe(204);
    const touched = keys.state('api').touches;
    expect(touched).toBe(2);
    expect(await keysOf()).toHaveLength(0);

    expect((await call('POST', '/vault/keys', { password: 'not it' })).status).toBe(401);
    expect(await keysOf()).toHaveLength(0);
    expect((await call('POST', '/vault/keys', { password: MINE })).status).toBe(200);
    expect(keys.state('api').touches).toBe(touched);
    expect(await keysOf()).toHaveLength(1);
    await call('POST', '/vault/lock');
    expect((await withKey(path, MINE, PIN)).status).toBe(200);
    await call('POST', '/vault/lock');
  }, 120_000);

  it('forgets a prepared key when the journal locks', async () => {
    const path = await freshJournal('prepared-forgotten');
    keys.create('api', {});
    expect((await unlock(path, MINE)).status).toBe(200);
    expect((await call('POST', '/vault/keys/prepare', {})).status).toBe(204);
    await call('POST', '/vault/lock');
    expect((await unlock(path, MINE)).status).toBe(200);
    const touches = keys.state('api').touches;
    expect((await call('POST', '/vault/keys', { password: MINE })).status).toBe(200);
    expect(keys.state('api').touches).toBe(touches + 2);
    await call('POST', '/vault/lock');
  }, 120_000);

  it("asks for the key's PIN when it has one, and names a wrong one", async () => {
    const path = await freshJournal('pinned');
    keys.create('api', { pin: PIN, alwaysUv: true });
    expect((await unlock(path, MINE)).status).toBe(200);
    expect((await call('GET', '/vault/keys')).json['present']).toMatchObject({ pinSet: true });

    expect((await call('POST', '/vault/keys', { password: MINE })).json.error?.code).toBe('KEY_PIN_REQUIRED');
    expect((await call('POST', '/vault/keys', { password: MINE, keyPin: '000000' })).json.error?.code).toBe('KEY_PIN_INVALID');
    expect((await call('POST', '/vault/keys', { password: MINE, keyPin: PIN })).status).toBe(200);

    await call('POST', '/vault/lock');
    expect((await withKey(path, MINE, PIN)).status).toBe(200);
    expect(await keysOf()).toHaveLength(1);
    await call('POST', '/vault/lock');
  }, 120_000);

  it('runs the same steps at the door whatever the file holds: the PIN asked up front, one touch, then the answer', async () => {
    const path = await freshJournal('door');
    keys.create('api', { pin: PIN, alwaysUv: true });
    expect((await unlock(path, MINE)).status).toBe(200);
    expect((await call('POST', '/vault/keys', { password: MINE, keyPin: PIN })).status).toBe(200);
    await call('POST', '/vault/lock');

    expect((await withKey(path, MINE)).json.error?.code).toBe('KEY_PIN_REQUIRED');
    expect((await withKey(path, 'not it')).json.error?.code).toBe('KEY_PIN_REQUIRED');

    let touches = keys.state('api').touches;
    expect((await withKey(path, 'not it', PIN)).json.error?.code).toBe('INVALID_CREDENTIALS');
    expect(keys.state('api').touches).toBe(touches + 1);
    expect((await withKey(path, 'not it', '000000')).json.error?.code).toBe('KEY_PIN_INVALID');
    expect((await withKey(path, MINE, '000000')).json.error?.code).toBe('KEY_PIN_INVALID');
    touches = keys.state('api').touches;
    expect((await withKey(path, MINE, PIN)).status).toBe(200);
    expect(keys.state('api').touches).toBe(touches + 1);
    await call('POST', '/vault/lock');

    keys.create('api', { pin: PIN, alwaysUv: true });
    expect((await withKey(path, MINE, PIN)).json.error?.code).toBe('INVALID_CREDENTIALS');
    expect(keys.state('api')).toMatchObject({ touches: 1, residentCredentials: 0 });
  }, 120_000);

  it('opens a journal without keys at the door with a key chosen, after the same touch', async () => {
    const path = await freshJournal('decoy-at-door');
    keys.create('api', { pin: PIN, alwaysUv: true });
    expect((await withKey(path, MINE, PIN)).status).toBe(200);
    expect(keys.state('api')).toMatchObject({ touches: 1, residentCredentials: 0 });
    expect(await keysOf()).toHaveLength(0);
    await call('POST', '/vault/lock');
  }, 120_000);

  it("follows the key: a key with a PIN is always asked for it, even one that would allow a touch alone", async () => {
    const path = await freshJournal('follows-key');
    keys.create('api', { pin: PIN });
    expect((await unlock(path, MINE)).status).toBe(200);
    expect((await call('GET', '/vault/keys')).json['present']).toMatchObject({ pinSet: true, alwaysUv: false });
    expect((await call('POST', '/vault/keys', { password: MINE, keyPin: PIN })).status).toBe(200);
    await call('POST', '/vault/lock');
    expect((await withKey(path, MINE, PIN)).status).toBe(200);
    expect(keys.state('api').lastUserVerified).toBe(true);
    await call('POST', '/vault/lock');
  }, 120_000);

  it('says so when a key made without its PIN now always asks for it', async () => {
    const path = await freshJournal('now-asks');
    keys.create('api', {});
    expect((await unlock(path, MINE)).status).toBe(200);
    expect((await call('POST', '/vault/keys', { password: MINE })).status).toBe(200);
    await call('POST', '/vault/lock');
    keys.set('api', { alwaysUv: true });
    expect((await withKey(path, MINE)).json.error?.code).toBe('KEY_ASKS_PIN_NOW');
    keys.set('api', { alwaysUv: false });
  }, 120_000);

  it('adds the key to the journals that ask for it when a container is made, and to no other', async () => {
    keys.create('api', {});
    expect((await call('GET', '/keys/present', undefined, '')).json['present']).toMatchObject({ pinSet: false });
    const path = join(workspace, 'made-with-key');
    await plan([0]);
    const made = await call(
      'POST',
      '/vault/create',
      { path, passwords: ['first journal', 'second journal'], withKey: [true, false], containerBytes: 8 * 1024 * 1024 },
      '',
    );
    expect(made.status).toBe(201);
    expect(keys.state('api').credentialsMade).toBe(1);
    expect(keys.state('api').residentCredentials).toBe(0);

    expect((await withKey(path, 'first journal')).status).toBe(200);
    expect(await keysOf()).toHaveLength(1);
    await call('POST', '/vault/lock');
    expect((await unlock(path, 'second journal')).status).toBe(200);
    expect(await keysOf()).toHaveLength(0);
    await call('POST', '/vault/lock');
  }, 180_000);

  it('refuses two journals with one password unless exactly one of them needs the key', async () => {
    keys.create('api', {});
    const make = (name: string, body: object) =>
      call('POST', '/vault/create', { path: join(workspace, name), containerBytes: 8 * 1024 * 1024, ...body }, '');
    expect((await make('dup-none', { passwords: ['same', 'same'] })).json.error?.code).toBe('INVALID_REQUEST');
    expect((await make('dup-both', { passwords: ['same', 'same'], withKey: [true, true] })).json.error?.code).toBe('INVALID_REQUEST');
    expect((await make('dup-three', { passwords: ['same', 'same', 'same'], withKey: [true, false, false] })).json.error?.code).toBe('INVALID_REQUEST');

    const path = join(workspace, 'dup-one-key');
    await plan([1]);
    expect((await make('dup-one-key', { passwords: ['same', 'same'], withKey: [false, true] })).status).toBe(201);
    expect((await unlock(path, 'same')).status).toBe(200);
    expect(await keysOf()).toHaveLength(0);
    await call('POST', '/vault/lock');
    expect((await withKey(path, 'same')).status).toBe(200);
    expect(await keysOf()).toHaveLength(1);
    await call('POST', '/vault/lock');
  }, 240_000);

  it('makes nothing when a shared password leans on a key that was not touched', async () => {
    keys.create('api', { denyTouch: true });
    const path = join(workspace, 'dup-untouched');
    expect((await call('POST', '/vault/create/draft', undefined, '')).status).toBe(204);
    expect((await call('POST', '/vault/create/draft/key', { journal: 1 }, '')).json.error?.code).toBe('KEY_NOT_TOUCHED');
    const made = await call(
      'POST',
      '/vault/create',
      { path, passwords: ['same', 'same'], withKey: [false, true], containerBytes: 8 * 1024 * 1024 },
      '',
    );
    expect(made.json.error?.code).toBe('INVALID_REQUEST');
    expect(existsSync(path)).toBe(false);
    await call('POST', '/vault/create/draft/discard', undefined, '');
  }, 240_000);

  it("checks the key's PIN and touch before a container is made, keeping nothing", async () => {
    keys.create('api', { pin: PIN, alwaysUv: true });
    expect((await call('POST', '/keys/check', {}, '')).json.error?.code).toBe('KEY_PIN_REQUIRED');
    expect((await call('POST', '/keys/check', { keyPin: '000000' }, '')).json.error?.code).toBe('KEY_PIN_INVALID');
    expect((await call('POST', '/keys/check', { keyPin: PIN }, '')).status).toBe(204);
    expect(keys.state('api')).toMatchObject({ residentCredentials: 0 });
  });

  it('makes nothing at all when a journal asked for the key and did not get it', async () => {
    keys.create('api', { denyTouch: true });
    const path = join(workspace, 'made-untouched');
    expect((await call('POST', '/vault/create/draft', undefined, '')).status).toBe(204);
    expect((await call('POST', '/vault/create/draft/key', { journal: 0 }, '')).json.error?.code).toBe('KEY_NOT_TOUCHED');
    const made = await call('POST', '/vault/create', { path, passwords: ['only journal'], withKey: [true], containerBytes: 8 * 1024 * 1024 }, '');
    expect(made.json.error?.code).toBe('INVALID_REQUEST');
    expect(existsSync(path)).toBe(false);
    await call('POST', '/vault/create/draft/discard', undefined, '');
    keys.create('api', {});
  }, 180_000);

  it('adding a key asks no other journal, and refuses to give two journals the same password and key', async () => {
    keys.create('api', { pin: PIN, alwaysUv: true });
    const path = join(workspace, 'shared-password');
    await plan([1], PIN);
    const made = await call(
      'POST',
      '/vault/create',
      { path, passwords: ['same one', 'same one'], withKey: [false, true], containerBytes: 8 * 1024 * 1024 },
      '',
    );
    expect(made.status).toBe(201);
    expect((await unlock(path, 'same one')).status).toBe(200);
    expect(await keysOf()).toEqual([]);
    expect((await call('POST', '/vault/keys/prepare', { keyPin: PIN })).status).toBe(204);
    const touched = keys.state('api').touches;
    const refused = await call('POST', '/vault/keys', { password: 'same one', keyPin: PIN });
    expect(refused.json.error?.code).toBe('PASSWORD_IN_USE');
    expect(keys.state('api').touches).toBe(touched);
    expect(await keysOf()).toEqual([]);
    await call('POST', '/vault/lock');
  }, 240_000);

  it('adds a first key with no touch at the password step', async () => {
    keys.create('api', { pin: PIN, alwaysUv: true });
    const path = await freshJournal('no-extra-touch');
    expect((await unlock(path, MINE)).status).toBe(200);
    expect((await call('POST', '/vault/keys/prepare', { keyPin: PIN })).status).toBe(204);
    const touched = keys.state('api').touches;
    expect((await call('POST', '/vault/keys', { password: MINE, keyPin: PIN })).status).toBe(200);
    expect(keys.state('api').touches).toBe(touched);
    await call('POST', '/vault/lock');
  }, 120_000);

  it('refuses a new password that already opens another journal in the file', async () => {
    keys.create('api', {});
    const path = join(workspace, 'two-journals');
    expect(
      (await call('POST', '/vault/create', { path, passwords: ['first one', 'second one'], containerBytes: 8 * 1024 * 1024 }, '')).status,
    ).toBe(201);
    expect((await unlock(path, 'first one')).status).toBe(200);
    const refused = await call('POST', '/vault/password', { currentPassword: 'first one', newPassword: 'second one' });
    expect(refused.json.error?.code).toBe('PASSWORD_IN_USE');
    await call('POST', '/vault/lock');
    expect((await unlock(path, 'first one')).status).toBe(200);
    await call('POST', '/vault/lock');
  }, 240_000);

  it('makes recovery words that open the journal alone, and choose a password that replaces the forgotten one', async () => {
    const path = await freshJournal('recovery');
    keys.create('api', {});
    expect((await unlock(path, MINE)).status).toBe(200);
    expect((await call('POST', '/vault/keys', { password: MINE })).status).toBe(200);
    expect((await call('POST', '/vault/recovery', { password: 'not it' })).status).toBe(401);
    const made = await call('POST', '/vault/recovery', { password: MINE });
    const words = made.json['words'] as string;
    expect(words.split(' ')).toHaveLength(24);
    expect((await call('GET', '/vault/keys')).json['recoveryWords']).toBe(true);
    await call('POST', '/vault/lock');

    expect((await call('POST', '/vault/unlock', { path, recoveryWords: 'not twenty four words' }, '')).json.error?.code).toBe('INVALID_CREDENTIALS');
    const opened = await call('POST', '/vault/unlock', { path, recoveryWords: words }, '');
    expect(opened.status).toBe(200);
    expect(opened.json['recovered']).toBe(true);
    session = opened.json['session'] as string;

    expect((await call('POST', '/vault/recovery/password', { newPassword: CHANGED })).status).toBe(204);
    expect(await keysOf()).toHaveLength(0);
    await call('POST', '/vault/lock');
    const { readerFor, unlockContainer } = await import('@wrenmi/container');
    const bytes = new Uint8Array(readFileSync(path));
    const reopened = await unlockContainer({ read: readerFor(bytes), fileSize: bytes.length, password: utf8(CHANGED), argon2id: sessions.argon2id });
    expect(reopened).not.toBeNull();
    expect((await unlock(path, MINE)).json.error?.code).toBe('INVALID_CREDENTIALS');
    expect((await unlock(path, CHANGED)).status).toBe(200);
    expect((await call('POST', '/vault/recovery/password', { newPassword: MINE })).status).toBe(409);
    await call('POST', '/vault/lock');
    expect((await call('POST', '/vault/unlock', { path, recoveryWords: words }, '')).status).toBe(200);
    await call('POST', '/vault/lock');

    expect((await unlock(path, CHANGED)).status).toBe(200);
    const removed = await call('POST', '/vault/recovery/remove', { password: CHANGED });
    expect(removed.json['recoveryWords']).toBe(false);
    await call('POST', '/vault/lock');
    expect((await call('POST', '/vault/unlock', { path, recoveryWords: words }, '')).status).toBe(401);
  }, 180_000);

  it('holds drawn words unwritten until they are kept, and drops them on discard and at a lock', async () => {
    const path = await freshJournal('recovery-draft');
    expect((await unlock(path, MINE)).status).toBe(200);
    expect((await call('POST', '/vault/recovery', { password: MINE, fromDraft: true })).status).toBe(409);
    expect((await call('GET', '/vault/keys')).json['recoveryWords']).toBe(false);

    const dropped = (await call('POST', '/vault/recovery/draft')).json['words'] as string;
    expect(dropped.split(' ')).toHaveLength(24);
    const before = readFileSync(path);
    expect((await call('POST', '/vault/recovery/draft/discard')).status).toBe(204);
    expect((await call('POST', '/vault/recovery', { password: MINE, fromDraft: true })).status).toBe(409);
    expect(readFileSync(path).equals(before)).toBe(true);

    const drawn = (await call('POST', '/vault/recovery/draft')).json['words'] as string;
    expect((await call('POST', '/vault/recovery', { password: 'not it', fromDraft: true })).status).toBe(401);
    const kept = await call('POST', '/vault/recovery', { password: MINE, fromDraft: true });
    expect(kept.status).toBe(200);
    expect(kept.json['words']).toBe(drawn);
    expect((await call('POST', '/vault/recovery', { password: MINE, fromDraft: true })).status).toBe(409);
    await call('POST', '/vault/lock');
    expect((await call('POST', '/vault/unlock', { path, recoveryWords: drawn }, '')).status).toBe(200);
    expect((await call('POST', '/vault/unlock', { path, recoveryWords: dropped }, '')).status).toBe(401);
    await call('POST', '/vault/lock');

    expect((await unlock(path, MINE)).status).toBe(200);
    await call('POST', '/vault/recovery/draft');
    await call('POST', '/vault/lock');
    expect((await unlock(path, MINE)).status).toBe(200);
    expect((await call('POST', '/vault/recovery', { password: MINE, fromDraft: true })).status).toBe(409);
    await call('POST', '/vault/lock');
  }, 180_000);

  describe('a key that opens with a touch alone', () => {
    const LEAVES_PIN = { pin: PIN, makeCredUvNotRqd: true } as const;
    const firstId = async (): Promise<number> => ((await keysOf())[0] as { id: number }).id;
    const added = async (name: string, rotatable = false): Promise<string> => {
      keys.create('api', LEAVES_PIN);
      const path = await freshJournal(name, rotatable);
      expect((await unlock(path, MINE)).status).toBe(200);
      expect((await call('POST', '/vault/keys', { password: MINE, keyPin: PIN })).status).toBe(200);
      return path;
    };

    it('says whether the key leaves its PIN to the application', async () => {
      keys.create('api', LEAVES_PIN);
      expect((await call('GET', '/keys/present', undefined, '')).json['present']).toMatchObject({ canSkipPin: true });
      keys.create('api', { pin: PIN, alwaysUv: true });
      expect((await call('GET', '/keys/present', undefined, '')).json['present']).toMatchObject({ canSkipPin: false });
    });

    it('is switched with the password and the PIN, then opens with a touch and no PIN', async () => {
      const path = await added('touch-only');
      expect((await call('POST', '/vault/keys/touch-only', { password: MINE, id: await firstId(), touchOnly: true })).json.error?.code).toBe(
        'KEY_PIN_REQUIRED',
      );
      const switched = await call('POST', '/vault/keys/touch-only', { password: MINE, id: await firstId(), touchOnly: true, keyPin: PIN });
      expect(switched.status).toBe(200);
      expect(switched.json['keys']).toEqual([expect.objectContaining({ touchOnly: true })]);
      await call('POST', '/vault/lock');

      expect((await withKey(path, MINE)).status).toBe(200);
      expect(keys.state('api').lastUserVerified).toBe(false);
      await call('POST', '/vault/lock');
      expect((await withKey(path, MINE, '000000')).json.error?.code).toBe('KEY_PIN_INVALID');
      expect((await withKey(path, MINE, PIN)).status).toBe(200);

      expect((await call('POST', '/vault/keys/touch-only', { password: MINE, id: await firstId(), touchOnly: false, keyPin: PIN })).status).toBe(200);
      await call('POST', '/vault/lock');
      expect((await withKey(path, MINE)).status).toBe(401);
      expect((await withKey(path, MINE, PIN)).status).toBe(200);
      await call('POST', '/vault/lock');
    }, 240_000);

    it('confirms every action the way it opens: a touch alone, even to change its keys', async () => {
      const path = await added('touch-only-changes');
      expect((await call('POST', '/vault/keys/touch-only', { password: MINE, id: await firstId(), touchOnly: true, keyPin: PIN })).status).toBe(200);
      await call('POST', '/vault/lock');
      expect((await withKey(path, MINE)).status).toBe(200);
      expect((await call('POST', '/vault/verify-password', { password: MINE })).status).toBe(204);
      expect((await call('POST', '/vault/recovery', { password: MINE })).status).toBe(200);
      expect((await call('POST', '/vault/keys/remove', { password: MINE, id: await firstId() })).status).toBe(200);
      expect(keys.state('api').lastUserVerified).toBe(false);
      await call('POST', '/vault/lock');
    }, 240_000);

    it('knows, with no touch, whether the key plugged in is already one of the journal’s, across a lock', async () => {
      const path = await added('already-added');
      const touches = keys.state('api').touches;
      expect((await call('GET', '/vault/keys')).json['present']).toMatchObject({ alreadyAdded: true });
      expect(keys.state('api').touches).toBe(touches);
      await call('POST', '/vault/lock');
      expect((await withKey(path, MINE, PIN)).status).toBe(200);
      expect((await call('GET', '/vault/keys')).json['present']).toMatchObject({ alreadyAdded: true });
      keys.create('api', LEAVES_PIN);
      expect((await call('GET', '/vault/keys')).json['present']).toMatchObject({ alreadyAdded: false });
      await call('POST', '/vault/lock');
    }, 240_000);

    it('asks the key once, at the confirmation, and the act that follows uses it once', async () => {
      await added('gatekeeper');
      const before = keys.state('api').touches;
      expect((await call('POST', '/vault/verify-password', { password: MINE, keyPin: PIN })).status).toBe(204);
      expect(keys.state('api').touches).toBe(before + 1);
      expect((await call('POST', '/vault/recovery', { password: MINE, keyPin: PIN })).status).toBe(200);
      expect(keys.state('api').touches).toBe(before + 1);
      expect((await call('POST', '/vault/recovery/remove', { password: MINE, keyPin: PIN })).status).toBe(200);
      expect(keys.state('api').touches).toBe(before + 2);
      expect((await call('POST', '/vault/verify-password', { password: MINE, keyPin: PIN })).status).toBe(204);
      expect((await call('POST', '/vault/recovery', { password: 'not mine', keyPin: PIN })).status).toBe(401);
      await call('POST', '/vault/lock');
    }, 240_000);

    it('changes the password and replaces the encryption keys on the confirmation’s one touch, and on nothing else', async () => {
      const path = await added('one-touch-change', true);
      const before = keys.state('api').touches;
      expect((await call('POST', '/vault/verify-password', { password: MINE, keyPin: PIN })).status).toBe(204);
      expect(keys.state('api').touches).toBe(before + 1);
      expect((await call('POST', '/vault/password', { currentPassword: MINE, newPassword: CHANGED, keyPin: PIN })).status).toBe(204);
      expect(keys.state('api').touches).toBe(before + 1);
      expect((await call('POST', '/vault/rotate-key', { password: CHANGED, keyPin: PIN })).status).toBe(204);
      expect(keys.state('api').touches).toBe(before + 1);
      expect((await withKey(path, CHANGED, PIN)).status).toBe(200);
      expect(keys.state('api').touches).toBe(before + 2);
      await call('POST', '/vault/lock');
    }, 240_000);

    it('holds the key’s answer for the confirmed password only, and for one change', async () => {
      await added('held-for-one');
      expect((await call('POST', '/vault/verify-password', { password: MINE, keyPin: PIN })).status).toBe(204);
      const touched = keys.state('api').touches;
      expect((await call('POST', '/vault/password', { currentPassword: MINE, newPassword: CHANGED, keyPin: PIN })).status).toBe(204);
      expect(keys.state('api').touches).toBe(touched);
      expect((await call('POST', '/vault/password', { currentPassword: CHANGED, newPassword: 'and again', keyPin: PIN })).status).toBe(204);
      expect(keys.state('api').touches).toBeGreaterThan(touched);
      await call('POST', '/vault/lock');
    }, 240_000);

    it('is not offered on a key that always asks for its PIN', async () => {
      keys.create('api', { pin: PIN, alwaysUv: true });
      const path = await freshJournal('always-asks');
      expect((await unlock(path, MINE)).status).toBe(200);
      expect((await call('POST', '/vault/keys', { password: MINE, keyPin: PIN })).status).toBe(200);
      const refused = await call('POST', '/vault/keys/touch-only', { password: MINE, id: await firstId(), touchOnly: true, keyPin: PIN });
      expect(refused.json.error?.code).toBe('KEY_ASKS_PIN_NOW');
      await call('POST', '/vault/lock');
      expect((await withKey(path, MINE)).json.error?.code).toBe('KEY_PIN_REQUIRED');
    }, 240_000);

    it('at the door with no PIN, a journal that needs its PIN, another journal and a wrong password look alike', async () => {
      const path = await added('no-pin-door');
      await call('POST', '/vault/lock');
      const touchesFor = async (password: string): Promise<{ status: number; touches: number }> => {
        const before = keys.state('api').touches;
        const reply = await withKey(path, password);
        if (reply.status === 200) await call('POST', '/vault/lock');
        return { status: reply.status, touches: keys.state('api').touches - before };
      };
      expect(await touchesFor(MINE)).toEqual({ status: 401, touches: 1 });
      expect(await touchesFor('not the password')).toEqual({ status: 401, touches: 1 });
    }, 240_000);
  });

  it('says nothing about a touch until a key is waiting for one', async () => {
    expect((await call('GET', '/vault/unlock/progress', undefined, '')).json).toMatchObject({ waitingForTouch: false });
  });

  it('says no key is plugged in, rather than failing some other way', async () => {
    const path = await freshJournal('none');
    keys.create('api', {});
    expect((await unlock(path, MINE)).status).toBe(200);
    const unplugged = keyService(keys.fido2, 'virtual:unplugged');
    expect(await unplugged.present()).toBeNull();
    await call('POST', '/vault/lock');
  });

  it('takes one key at a time: with two plugged in it says so, and a journal without keys still opens', async () => {
    const path = await freshJournal('two-keys');
    const listed = ['several-a', 'several-b'].map((name) => ({ path: keys.create(name, {}), manufacturer: 'Virtual', product: name, vendorId: 0, productId: 0 }));
    const two = keyService({ ...keys.fido2, list: async () => listed });
    const manager = new VaultSessionManager(await (await import('@wrenmi/container')).loadArgon2id(), { deviceIdPath: join(workspace, 'device-two'), keys: two });
    expect(await manager.severalKeys()).toBe(true);
    expect(await manager.presentKeyAnywhere()).toBeNull();
    await expect(manager.unlock(path, utf8(MINE), undefined, undefined, true)).rejects.toMatchObject({ code: 'SEVERAL_KEYS' });
    const handle = await manager.unlock(path, utf8(MINE));
    await expect(manager.prepareKey(handle)).rejects.toMatchObject({ code: 'SEVERAL_KEYS' });
    await manager.changePassword(handle, utf8(MINE), utf8(MINE + ' new'), undefined);
    await manager.lock();
  });

  it('adds a second key only after one of the journal\'s keys confirms, with the new key plugged in then', async () => {
    const path = await freshJournal('second-key-swapped');
    const first = keys.create('swap-first', { pin: PIN, alwaysUv: true });
    const second = keys.create('swap-second', { pin: PIN, alwaysUv: true });
    let plugged = first;
    const swappable: KeyService = {
      fido2: keys.fido2,
      presentAll: () => keyService(keys.fido2, plugged).presentAll(),
      present: () => keyService(keys.fido2, plugged).present(),
      several: async () => false,
    };
    const manager = new VaultSessionManager(await (await import('@wrenmi/container')).loadArgon2id(), { deviceIdPath: join(workspace, 'device-swap'), keys: swappable });
    const handle = await manager.unlock(path, utf8(MINE));
    await manager.prepareKey(handle, PIN);
    expect(await manager.addKey(handle, utf8(MINE), PIN)).toHaveLength(1);

    plugged = second;
    await manager.prepareKey(handle, PIN);
    plugged = first;
    await expect(manager.addKey(handle, utf8(MINE), PIN)).rejects.toMatchObject({ code: 'CONFIRM_KEY_AGAIN' });
    expect(manager.listKeys(handle)).toHaveLength(1);

    expect(await manager.verifyPassword(handle, utf8(MINE), PIN, true, NEW_KEY_CONFIRMATION_MS)).toBe(true);
    plugged = second;
    expect(await manager.addKey(handle, utf8(MINE), PIN)).toHaveLength(2);
    await manager.lock();

    for (const one of [first, second]) {
      plugged = one;
      const opened = await manager.unlock(path, utf8(MINE), PIN, undefined, true);
      expect(opened).toBeTruthy();
      await manager.lock();
    }
  }, 240_000);

  it('adds a second key straight after the first, with nothing asked again, and each opens the journal alone', async () => {
    const path = await freshJournal('second-key-straight-after');
    const first = keys.create('after-first', { pin: PIN, alwaysUv: true });
    const second = keys.create('after-second', { pin: PIN, alwaysUv: true });
    let plugged = first;
    const swappable: KeyService = {
      fido2: keys.fido2,
      presentAll: () => keyService(keys.fido2, plugged).presentAll(),
      present: () => keyService(keys.fido2, plugged).present(),
      several: async () => false,
    };
    const manager = new VaultSessionManager(await (await import('@wrenmi/container')).loadArgon2id(), { deviceIdPath: join(workspace, 'device-after'), keys: swappable });
    const handle = await manager.unlock(path, utf8(MINE));
    expect(await manager.addKey(handle, utf8(MINE), PIN, true)).toHaveLength(1);
    const touchedFirst = keys.state('after-first').touches;
    plugged = second;
    expect(await manager.addKey(handle, utf8(MINE), PIN)).toHaveLength(2);
    expect(keys.state('after-first').touches).toBe(touchedFirst);
    await expect(manager.addKey(handle, utf8(MINE), PIN)).rejects.toMatchObject({ code: 'CONFIRM_KEY_AGAIN' });
    await manager.lock();
    for (const one of [first, second]) {
      plugged = one;
      await manager.unlock(path, utf8(MINE), PIN, undefined, true);
      await manager.lock();
    }
  }, 240_000);
});

