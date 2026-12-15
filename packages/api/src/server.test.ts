import { request } from 'node:http';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ApiFailure, MAX_BODY_BYTES, Router } from './router.js';
import { sendBody } from './send-body.js';
import { startApiServer, type ApiServer } from './server.js';
import { MAX_SOCKET_PATH_BYTES, apiSocketPath, assertUsableSocketPath, runtimeDirectory } from './socket.js';

const isWindows = process.platform === 'win32';
let server: ApiServer;
let socketPath = '';
let workspace = '';

interface Reply {
  readonly status: number;
  readonly json: {
    readonly error?: { readonly code: string; readonly message: string };
    readonly [key: string]: unknown;
  };
}

function call(method: string, path: string, body?: unknown): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
    const req = request(
      {
        socketPath,
        path,
        method,
        headers:
          payload === undefined
            ? {}
            : { 'content-type': 'application/json', 'content-length': String(payload.byteLength) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode ?? 0,
            json: (text === '' ? {} : JSON.parse(text)) as Reply['json'],
          });
        });
      },
    );
    req.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EPIPE' || error.code === 'ECONNRESET') return;
      reject(error);
    });
    if (payload !== undefined) req.write(payload, () => undefined);
    req.end();
  });
}

beforeAll(async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  workspace = mkdtempSync(join(here, '..', 'build-test-'));
  socketPath = isWindows
    ? `\\\\.\\pipe\\wrenmi-test-${String(process.pid)}`
    : join(runtimeDirectory(), `wj-test-server-${String(process.pid)}.sock`);

  const router = new Router()
    .add('GET', '/health', () => ({ status: 200, body: { ok: true } }))
    .add('GET', '/entries/:docId', (ctx) => ({ status: 200, body: { docId: ctx.params.docId } }))
    .add('GET', '/search', (ctx) => ({ status: 200, body: { q: ctx.query.get('q') } }))
    .add('POST', '/echo', (ctx) => ({ status: 201, body: ctx.body }))
    .add('POST', '/fail', () => {
      throw new ApiFailure(404, 'NOT_FOUND', 'no such thing');
    })
    .add('POST', '/boom', () => {
      throw new Error('a secret value from a decrypted record');
    });

  server = await startApiServer(router, { socketPath });
});

afterAll(async () => {
  await server.close();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe('the API server', () => {
  it('answers over the socket', async () => {
    const res = await call('GET', '/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });
  });

  it('serves the same route with or without the API base prefix', async () => {
    expect((await call('GET', '/health')).status).toBe(200);
    expect((await call('GET', '/api/v1/health')).status).toBe(200);
  });

  it('binds no TCP port at all', () => {
    expect(server.address).toBe(socketPath);
    expect(server.address).not.toMatch(/^\d+$/);
    expect(server.address).not.toContain('127.0.0.1');
  });

  it.skipIf(isWindows)('creates the socket unreadable by anyone else', () => {
    const mode = statSync(socketPath).mode & 0o777;
    expect(mode & 0o077, `socket mode was ${mode.toString(8)}`).toBe(0);
  });

  it.skipIf(isWindows)('keeps its runtime directory private, which is the real control', () => {
    const mode = statSync(runtimeDirectory()).mode & 0o777;
    expect(mode).toBe(0o700);
  });

  it.skipIf(isWindows)('puts the socket somewhere per-user, never a shared temp', () => {
    expect(apiSocketPath(1234)).toContain('wrenmi-1234.sock');
    expect(apiSocketPath(1234)).not.toMatch(/^\/tmp\//);
  });

  it.skipIf(isWindows)('refuses a socket path the kernel cannot hold', () => {
    const tooLong = `/tmp/${'x'.repeat(MAX_SOCKET_PATH_BYTES)}.sock`;
    expect(() => assertUsableSocketPath(tooLong)).toThrow(/over the 104-byte limit/);
    expect(() => assertUsableSocketPath(socketPath)).not.toThrow();
  });

  it('reads path parameters and query strings', async () => {
    expect((await call('GET', '/entries/abc123')).json).toEqual({ docId: 'abc123' });
    expect((await call('GET', '/search?q=mountains')).json).toEqual({ q: 'mountains' });
  });

  it('round-trips a JSON body', async () => {
    const res = await call('POST', '/echo', { title: 'hello', tags: ['a', 'b'] });
    expect(res.status).toBe(201);
    expect(res.json).toEqual({ title: 'hello', tags: ['a', 'b'] });
  });

  it('returns the contract error envelope for an unknown route', async () => {
    const res = await call('GET', '/nope');
    expect(res.status).toBe(404);
    expect(res.json.error?.code).toBe('NOT_FOUND');
  });

  it('lets a handler choose a contract error', async () => {
    const res = await call('POST', '/fail', {});
    expect(res.status).toBe(404);
    expect(res.json.error?.code).toBe('NOT_FOUND');
    expect(res.json.error?.message).toBe('no such thing');
  });

  it('never leaks an unexpected error message to the caller', async () => {
    const res = await call('POST', '/boom', {});
    expect(res.status).toBe(500);
    expect(res.json.error?.code).toBe('INTERNAL');
    expect(res.json.error?.message).toBe('internal error');
    expect(JSON.stringify(res.json)).not.toContain('secret value');
  });

  it('rejects a body that is not JSON', async () => {
    const res = await new Promise<Reply>((resolve, reject) => {
      const req = request({ socketPath, path: '/echo', method: 'POST' }, (r) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () =>
          resolve({
            status: r.statusCode ?? 0,
            json: JSON.parse(Buffer.concat(chunks).toString()) as Reply['json'],
          }),
        );
      });
      req.on('error', reject);
      req.end('{not json');
    });
    expect(res.status).toBe(400);
    expect(res.json.error?.code).toBe('INVALID_REQUEST');
  });

  it('bounds the request body as it arrives', async () => {
    const huge = 'x'.repeat(MAX_BODY_BYTES + 1024);
    const res = await call('POST', '/echo', { huge });
    expect(res.status).toBe(413);
    expect(res.json.error?.code).toBe('INVALID_REQUEST');
  });
});

describe('a body announced before it is sent', () => {
  function announced(path: string, payload: Buffer | undefined, length = payload?.byteLength ?? 0) {
    return new Promise<{ status: number; json: Reply['json']; continued: boolean }>((resolve, reject) => {
      let continued = false;
      const req = request(
        { socketPath, path, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': String(length) } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({ status: res.statusCode ?? 0, json: (text === '' ? {} : JSON.parse(text)) as Reply['json'], continued });
          });
        },
      );
      req.on('continue', () => {
        continued = true;
      });
      req.on('error', reject);
      sendBody(req, payload);
    });
  }

  it('refuses a body larger than its route takes before any of it is sent', async () => {
    const res = await announced('/echo', Buffer.alloc(MAX_BODY_BYTES + 1024, 0x20));
    expect(res.status).toBe(413);
    expect(res.json.error?.code).toBe('INVALID_REQUEST');
    expect(res.continued).toBe(false);
  });

  it('tells a body within bounds to go on, and handles it as any other', async () => {
    const res = await announced('/echo', Buffer.from(JSON.stringify({ hello: 'world' })));
    expect(res.continued).toBe(true);
    expect(res.status).toBe(201);
    expect(res.json).toEqual({ hello: 'world' });
  });

  it('still bounds the body as it arrives when the announced length was not the truth', async () => {
    const body = Buffer.from(JSON.stringify({ huge: 'x'.repeat(MAX_BODY_BYTES + 1024) }));
    const res = await new Promise<number>((resolve) => {
      const req = request(
        { socketPath, path: '/echo', method: 'POST', headers: { 'content-type': 'application/json', expect: '100-continue', 'transfer-encoding': 'chunked' } },
        (r) => {
          r.resume();
          r.on('end', () => resolve(r.statusCode ?? 0));
        },
      );
      req.on('error', () => undefined);
      req.on('continue', () => req.end(body));
      req.flushHeaders();
    });
    expect(res).toBe(413);
  });
});
