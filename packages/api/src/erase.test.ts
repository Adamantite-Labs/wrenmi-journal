import { randomFillSync } from 'node:crypto';
import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DELETE_PHRASE, DestroyVaultRequest, RESET_PHRASE, phraseFor } from '@wrenmi/api-contract';
import type { Argon2idFn } from '@wrenmi/core';

import { SESSION_HEADER, buildRoutes } from './routes.js';
import { startApiServer } from './server.js';
import { socketPathFor } from './socket.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'));
const randomBytes = (n: number): Uint8Array => {
  const b = new Uint8Array(n);
  randomFillSync(b);
  return b;
};
const text = (s: string) => new TextEncoder().encode(s);
const GONE = 'the journal that will be erased';
const KEPT = 'the journal beside it';

let workspace = '';
let path = '';
let argon2id: Argon2idFn;

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'erase-'));
  path = join(workspace, 'container');
  writeFileSync(path, createContainer(randomBytes, { regionBytes: 512 * 1024 }).bytes);
  argon2id = await loadArgon2id();
  await createVault({ path, slot: 0, password: text(GONE), argon2id, randomBytes });
  await createVault({ path, slot: 1, password: text(KEPT), argon2id, randomBytes });
}, 300_000);

afterAll(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

const failure = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
    return 'none';
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
};

describe('the erase request', () => {
  it('never carries a new password, which an erased journal could not have', () => {
    const base = { password: 'p', phrase: DELETE_PHRASE, acknowledged: true as const };
    expect(DestroyVaultRequest.safeParse({ ...base, erase: true }).success).toBe(true);
    expect(DestroyVaultRequest.safeParse({ ...base, erase: true, newPassword: 'x' }).success).toBe(false);
    expect(DestroyVaultRequest.safeParse({ ...base, phrase: RESET_PHRASE, newPassword: 'x' }).success).toBe(true);
  });

  it('asks for the words of the act chosen, so one cannot stand in for the other', () => {
    expect(phraseFor(false)).toBe('RESET JOURNAL');
    expect(phraseFor(true)).toBe('DELETE JOURNAL');
  });
});

describe.skipIf(!addonBuilt)('a journal erased completely', () => {
  it('erases nothing on a wrong password, and leaves the person in the journal', async () => {
    const sessions = new VaultSessionManager(argon2id);
    const handle = await sessions.unlock(path, text(GONE));
    expect(await failure(() => sessions.destroy(handle, text('not this one'), undefined, true))).toBe('INVALID_CREDENTIALS');
    expect(sessions.isUnlocked).toBe(true);
    await sessions.lock();
    const reopened = new VaultSessionManager(argon2id);
    expect(await failure(() => reopened.unlock(path, text(GONE)))).toBe('none');
    await reopened.lock();
  }, 120_000);

  it('answers its password afterwards as one that never existed, and keeps the other journal', async () => {
    const sessions = new VaultSessionManager(argon2id);
    const handle = await sessions.unlock(path, text(GONE));
    expect(await sessions.destroy(handle, text(GONE), undefined, true)).toEqual({ passwordChanged: false, erased: true, keysKept: 0 });
    expect(sessions.isUnlocked).toBe(false);
    const after = new VaultSessionManager(argon2id);
    expect(await failure(() => after.unlock(path, text(GONE)))).toBe('INVALID_CREDENTIALS');
    expect(await failure(() => after.unlock(path, text('a password nobody ever set')))).toBe('INVALID_CREDENTIALS');
    expect(await failure(() => after.unlock(path, text(KEPT)))).toBe('none');
    await after.lock();
  }, 120_000);
});

function call(socketPath: string, method: string, path: string, body: unknown, handle: string): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const headers: Record<string, string> = { 'content-type': 'application/json', 'content-length': String(payload.byteLength) };
    if (handle !== '') headers[SESSION_HEADER] = handle;
    const req = request({ socketPath, path: `/api/v1${path}`, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode ?? 0, json: (text === '' ? {} : JSON.parse(text)) as Record<string, unknown> });
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

describe.skipIf(!addonBuilt)('the route asks for the words of the act chosen', () => {
  it('refuses RESET JOURNAL for a delete and DELETE JOURNAL for a reset, and leaves the journal as it was', async () => {
    const { createContainer, createVault } = await import('@wrenmi/container');
    const own = join(workspace, 'phrases');
    writeFileSync(own, createContainer(randomBytes, { regionBytes: 512 * 1024 }).bytes);
    await createVault({ path: own, slot: 2, password: text(KEPT), argon2id, randomBytes });
    const sessions = new VaultSessionManager(argon2id);
    const socketPath = socketPathFor(`wj-test-erase-${String(process.pid)}`);
    const server = await startApiServer(buildRoutes(sessions), { socketPath });
    try {
      const opened = await call(socketPath, 'POST', '/vault/unlock', { path: own, password: KEPT }, '');
      const handle = String(opened.json['session']);
      const base = { password: KEPT, acknowledged: true };
      for (const wrong of [
        { ...base, phrase: RESET_PHRASE, erase: true },
        { ...base, phrase: DELETE_PHRASE },
        { ...base, phrase: 'DELETE', erase: true },
      ]) {
        expect((await call(socketPath, 'POST', '/vault/destroy', wrong, handle)).status, JSON.stringify(wrong)).toBe(400);
      }
      expect(sessions.isUnlocked).toBe(true);
      const done = await call(socketPath, 'POST', '/vault/destroy', { ...base, phrase: DELETE_PHRASE, erase: true }, handle);
      expect(done.status).toBe(200);
      expect(done.json).toEqual({ passwordChanged: false, erased: true, keysKept: 0 });
    } finally {
      await sessions.lock();
      await server.close();
    }
  }, 120_000);
});
