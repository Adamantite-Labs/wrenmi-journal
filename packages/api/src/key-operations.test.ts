import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { utf8, type Argon2idFn } from '@wrenmi/core';

import { SESSION_HEADER, buildRoutes } from './routes.js';
import { startApiServer, type ApiServer } from './server.js';
import { socketPathFor } from './socket.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const MINE = 'the password to the journal I am looking at';
const SIBLING = 'the password to the other journal in this container';
const CHANGED = 'the password I would rather have from now on';

const ROTATABLE_REGION_BYTES = 2 * 512 * 1024;
const FLOOR_REGION_BYTES = 512 * 1024;

let server: ApiServer;
let socketPath = '';
let workspace = '';
let sessions: VaultSessionManager | undefined;
let argon2id: Argon2idFn;
let containerPath = '';
let fullPath = '';
let session = '';

let notebook = { session: '', docId: '' };

async function write(entry: { title: string; body: string }): Promise<void> {
  if (notebook.session !== session) {
    const made = await call('POST', '/notebooks', { title: 'Tests', parentId: null });
    notebook = { session, docId: String(made.json.docId ?? '') };
  }
  await call('POST', '/entries', { ...entry, notebookId: notebook.docId });
}

interface Reply {
  readonly status: number;
  readonly json: {
    readonly error?: { readonly code: string; readonly message: string };
    readonly session?: string;
    readonly entries?: { title: string }[];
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

async function unlock(path: string, password: string): Promise<Reply> {
  const reply = await call('POST', '/vault/unlock', { path, password }, '');
  if (typeof reply.json.session === 'string') session = reply.json.session;
  return reply;
}

const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');

  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'keyops-'));
  socketPath = socketPathFor(`wj-test-keyops-${String(process.pid)}`);
  argon2id = await loadArgon2id();

  containerPath = join(workspace, 'container');
  writeFileSync(
    containerPath,
    createContainer(randomBytes, { regionBytes: ROTATABLE_REGION_BYTES }).bytes,
  );
  for (const [slot, password] of [
    [1, MINE],
    [2, SIBLING],
  ] as const) {
    await createVault({
      path: containerPath,
      slot,
      password: utf8(password),
      argon2id,
      randomBytes,
    });
  }

  fullPath = join(workspace, 'full');
  writeFileSync(fullPath, createContainer(randomBytes, { regionBytes: FLOOR_REGION_BYTES }).bytes);
  await createVault({
    path: fullPath,
    slot: 2,
    password: utf8(MINE),
    argon2id,
    randomBytes,
  });

  sessions = new VaultSessionManager(argon2id, { deviceIdPath: join(workspace, 'device') });
  server = await startApiServer(buildRoutes(sessions), { socketPath });
}, 600_000);

afterAll(async () => {
  if (server !== undefined) await server.close();
  if (sessions !== undefined) await sessions.lock();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('proving the password again', () => {
  it('answers 204 for this journal’s password, and 401 in one word for anything else', async () => {
    expect((await unlock(containerPath, MINE)).status).toBe(200);
    try {
      expect((await call('POST', '/vault/verify-password', { password: MINE })).status).toBe(204);

      for (const password of [SIBLING, 'not the password to anything']) {
        const refused = await call('POST', '/vault/verify-password', { password });
        expect(refused.status).toBe(401);
        expect(refused.json.error?.code).toBe('INVALID_CREDENTIALS');
        expect(JSON.stringify(refused.json)).not.toMatch(/slot|other|different vault/i);
      }
    } finally {
      await call('POST', '/vault/lock');
    }
  }, 600_000);
});

describe.skipIf(!addonBuilt)('changing the password (the cheap half)', () => {
  it('is refused when the current password given is wrong', async () => {
    expect((await unlock(containerPath, MINE)).status).toBe(200);
    await write({ title: 'before', body: 'written under the old password' });

    const refused = await call('POST', '/vault/password', {
      currentPassword: 'not the password to anything',
      newPassword: CHANGED,
    });
    expect(refused.status).toBe(401);
    expect(refused.json.error?.code).toBe('INVALID_CREDENTIALS');
  }, 300_000);

  it('refuses a sibling vault’s password, and says nothing about the sibling', async () => {
    const refused = await call('POST', '/vault/password', {
      currentPassword: SIBLING,
      newPassword: CHANGED,
    });
    expect(refused.status).toBe(401);
    expect(refused.json.error?.code).toBe('INVALID_CREDENTIALS');
    expect(JSON.stringify(refused.json)).not.toMatch(/slot|other|different vault/i);
  }, 300_000);

  it('leaves the sibling’s own password working', async () => {
    await call('POST', '/vault/lock');
    expect((await unlock(containerPath, SIBLING)).status).toBe(200);
    await call('POST', '/vault/lock');
  }, 300_000);

  it('changes the password and leaves the journal open', async () => {
    expect((await unlock(containerPath, MINE)).status).toBe(200);

    const changed = await call('POST', '/vault/password', {
      currentPassword: MINE,
      newPassword: CHANGED,
    });
    expect(changed.status).toBe(204);

    const listed = await call('GET', '/entries');
    expect(listed.status).toBe(200);
    expect(listed.json.entries?.map((e) => e.title)).toContain('before');
  }, 300_000);

  it('leaves what was written under the old password readable, and the old password useless', async () => {
    await call('POST', '/vault/lock');

    expect((await unlock(containerPath, MINE)).status).toBe(401);

    expect((await unlock(containerPath, CHANGED)).status).toBe(200);
    const listed = await call('GET', '/entries');
    expect(listed.json.entries?.map((e) => e.title)).toContain('before');
  }, 300_000);

  it('does not advance the key epoch', async () => {
    await call('POST', '/vault/lock');
    const { acquireContainerLock, openVault } = await import('@wrenmi/container');
    const held = acquireContainerLock(containerPath);
    expect(held).not.toBeNull();
    const vault = await openVault({
      path: containerPath,
      password: utf8(CHANGED),
      argon2id,
      randomBytes,
    });
    expect(vault).not.toBeNull();
    try {
      expect(vault?.session.header.keyEpoch).toBe(0);
    } finally {
      await vault?.close();
      held?.release();
    }
  }, 300_000);
});

describe.skipIf(!addonBuilt)('replacing the keys (the expensive half)', () => {
  it('rotates, closes the vault, and leaves the password alone', async () => {
    expect((await unlock(containerPath, CHANGED)).status).toBe(200);

    const rotated = await call('POST', '/vault/rotate-key', { password: CHANGED });
    expect(rotated.status).toBe(204);

    expect((await call('GET', '/entries')).status).toBe(401);

    expect((await unlock(containerPath, CHANGED)).status).toBe(200);
    const listed = await call('GET', '/entries');
    expect(listed.json.entries?.map((e) => e.title)).toContain('before');
    await call('POST', '/vault/lock');
  }, 300_000);

  it('gives the single failure for a wrong password, having closed the vault either way', async () => {
    expect((await unlock(containerPath, CHANGED)).status).toBe(200);

    const refused = await call('POST', '/vault/rotate-key', { password: 'not this journal’s' });
    expect(refused.status).toBe(401);
    expect(refused.json.error?.code).toBe('INVALID_CREDENTIALS');
    expect((await call('GET', '/entries')).status).toBe(401);
  }, 300_000);

  it('refuses a vault too full to rotate, and leaves it open', async () => {
    expect((await unlock(fullPath, MINE)).status).toBe(200);

    for (let i = 0; i < 40; i++) {
      await write({
        title: `entry ${String(i)}`,
        body: 'a paragraph of ordinary journal text, about this long, give or take a clause',
      });
    }

    const refused = await call('POST', '/vault/rotate-key', { password: MINE });
    expect(refused.status).toBe(409);
    expect(refused.json.error?.code).toBe('ROTATION_NO_HEADROOM');

    const listed = await call('GET', '/entries');
    expect(listed.status).toBe(200);
    expect(listed.json.entries?.length).toBeGreaterThan(0);
    await call('POST', '/vault/lock');
  }, 600_000);
});
