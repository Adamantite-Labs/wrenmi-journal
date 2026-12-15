import { request } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { QUANTUM_BYTES } from '@wrenmi/container';
import { SLOT_COUNT } from '@wrenmi/core';

import { Diagnostics, redact } from './diagnostics.js';
import { classify } from './failure.js';
import { ApiFailure } from './router.js';
import { buildRoutes } from './routes.js';
import { startApiServer, type ApiServer } from './server.js';
import { socketPathFor } from './socket.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const ready = existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'));
const FLOOR = QUANTUM_BYTES * SLOT_COUNT + 65536;
const errno = (code: string): Error => Object.assign(new Error(`${code}: failed, open '/home/someone/secret.journal'`), { code });

describe('a failure turned into its cause', () => {
  it('names the disk, the folder and the build, and nothing it cannot act on', () => {
    expect(classify(errno('ENOSPC'))?.code).toBe('DISK_FULL');
    expect(classify(errno('EDQUOT'))?.code).toBe('DISK_FULL');
    expect(classify(errno('EROFS'))?.code).toBe('CANNOT_WRITE');
    expect(classify(errno('EACCES'))?.code).toBe('CANNOT_WRITE');
    expect(classify(errno('EPERM'))?.code).toBe('CANNOT_WRITE');
    expect(classify(Object.assign(new Error('x'), { code: 'ADDON_OUT_OF_DATE' }))?.code).toBe('ADDON_OUT_OF_DATE');
    expect(classify(new Error('something else'))).toBeUndefined();
    expect(classify('a string')).toBeUndefined();
  });

  it('says a file exists or a folder is missing only where the request names a file to make', () => {
    expect(classify(errno('EEXIST'))).toBeUndefined();
    expect(classify(errno('ENOENT'))).toBeUndefined();
    expect(classify(errno('EEXIST'), { writing: true })?.code).toBe('FILE_EXISTS');
    expect(classify(errno('ENOENT'), { writing: true })?.code).toBe('FOLDER_MISSING');
    expect(classify(errno('ENOTDIR'), { writing: true })?.code).toBe('FOLDER_MISSING');
  });

  it('never puts a path in the message', () => {
    for (const code of ['ENOSPC', 'EROFS', 'EACCES', 'EEXIST', 'ENOENT']) {
      expect(classify(errno(code), { writing: true })?.message).not.toMatch(/[\\/]/);
    }
  });
});

describe('the diagnostics kept', () => {
  it('takes out paths, ids and long numbers', () => {
    expect(redact("EEXIST: file already exists, open '/home/someone/Journals/secret.journal'")).toBe(
      "EEXIST: file already exists, open '<path>'",
    );
    expect(redact('C:\\Users\\someone\\secret.journal is busy')).toBe('<path> is busy');
    expect(redact('entry 0123456789abcdef0123456789abcdef not found')).toBe('entry <id> not found');
    expect(redact('at byte 123456789')).toBe('at byte <n>');
  });

  it('keeps the last fifty, and empties on clear', () => {
    const kept = new Diagnostics();
    for (let i = 0; i < 60; i++) kept.record('GET /x', new Error(`number ${String(i)}`), undefined);
    expect(kept.size).toBe(50);
    expect(kept.text({})).toContain('number 59');
    expect(kept.text({})).not.toContain('number 9\n');
    kept.clear();
    expect(kept.size).toBe(0);
    expect(kept.text({})).toContain('(none)');
  });

  it('records the cause under a refusal that carries one', () => {
    const kept = new Diagnostics();
    const refusal = new ApiFailure(400, 'CREATE_FAILED', 'x', { cause: errno('EIO') });
    kept.record('POST /vault/create', refusal, refusal);
    expect(kept.text({})).toMatch(/POST \/vault\/create {2}CREATE_FAILED {2}Error EIO/);
  });
});

let server: ApiServer;
let sessions: VaultSessionManager;
let socketPath = '';
let workspace = '';

function call(method: string, route: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
    const headers: Record<string, string> =
      payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(payload.byteLength) };
    const req = request({ socketPath, path: `/api/v1${route}`, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode ?? 0, json: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>) });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const codeOf = (reply: { json: Record<string, unknown> }): string | undefined =>
  (reply.json['error'] as { code?: string } | undefined)?.code;
const create = (path: string) =>
  call('POST', '/vault/create', { path, containerBytes: FLOOR, passwords: ['a long enough password for this'] });
const diagnosticsText = async (): Promise<string> => (await call('GET', '/diagnostics')).json['text'] as string;

beforeAll(async () => {
  if (!ready) return;
  const { loadArgon2id } = await import('@wrenmi/container');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'failures-'));
  socketPath = socketPathFor(`wj-test-failures-${String(process.pid)}`);
  sessions = new VaultSessionManager(await loadArgon2id(), { deviceIdPath: join(workspace, 'device') });
  server = await startApiServer(buildRoutes(sessions), { socketPath });
}, 600_000);

afterAll(async () => {
  if (server !== undefined) await server.close();
  if (sessions !== undefined) await sessions.lock();
  if (workspace !== '') {
    chmodSync(workspace, 0o700);
    rmSync(workspace, { recursive: true, force: true });
  }
});

describe.skipIf(!ready)('creating a container that cannot be made', () => {
  it('says a file is already there', async () => {
    const taken = join(workspace, 'taken');
    writeFileSync(taken, 'something');
    expect(codeOf(await create(taken))).toBe('FILE_EXISTS');
  }, 120_000);

  it('says the folder is not there', async () => {
    expect(codeOf(await create(join(workspace, 'no-such-folder', 'journal')))).toBe('FOLDER_MISSING');
  }, 120_000);

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'says the folder cannot be written to',
    async () => {
      const shut = join(workspace, 'shut');
      mkdirSync(shut);
      chmodSync(shut, 0o500);
      try {
        expect(codeOf(await create(join(shut, 'journal')))).toBe('CANNOT_WRITE');
      } finally {
        chmodSync(shut, 0o700);
      }
    },
    120_000,
  );

  it('keeps each failure for the diagnostics file, without its path', async () => {
    const text = await diagnosticsText();
    expect(text).toContain('POST /vault/create');
    expect(text).toContain('FILE_EXISTS');
    expect(text).not.toContain(workspace);
    expect(text).not.toContain('no-such-folder');
  });

  it('keeps nothing from an unlock, and empties at every unlock', async () => {
    const missing = await call('POST', '/vault/unlock', { path: join(workspace, 'not-a-container'), password: 'whatever it is' });
    expect(codeOf(missing)).toBe('INVALID_CREDENTIALS');
    const text = await diagnosticsText();
    expect(text).not.toContain('/vault/unlock');
    expect(text).toContain('(none)');
    expect((await call('GET', '/diagnostics')).json['failures']).toBe(0);
  });

  it('empties at every lock', async () => {
    await create(join(workspace, 'no-such-folder', 'again'));
    expect((await call('GET', '/diagnostics')).json['failures']).toBe(1);
    await call('POST', '/vault/lock');
    expect((await call('GET', '/diagnostics')).json['failures']).toBe(0);
  }, 120_000);
});
