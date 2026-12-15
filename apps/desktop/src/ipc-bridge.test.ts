import { createServer, type Server } from 'node:http';
import { rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { SESSION_HEADER, isWindows, socketPathFor } from '@wrenmi/api';
import { buildOpenApiDocument } from '@wrenmi/api-contract';

import { ALLOWED_PATH, IpcBridge, isLockRequest, isPollRequest, isSensitiveRequest } from './ipc-bridge.js';

const WINDOW = 1;
const OTHER = 2;

let server: Server;
let socketPath = '';
const seen: { path: string | undefined; session: string | undefined }[] = [];
const held: (() => void)[] = [];

beforeAll(async () => {
  socketPath = socketPathFor(`wj-test-bridge-${String(process.pid)}`);
  if (!isWindows) rmSync(socketPath, { force: true });

  server = createServer((req, res) => {
    seen.push({
      path: req.url,
      session: typeof req.headers[SESSION_HEADER] === 'string'
        ? (req.headers[SESSION_HEADER] as string)
        : undefined,
    });
    if (req.url?.endsWith('?hold') === true) {
      held.push(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/api/v1/vault/unlock') {
      res.end(JSON.stringify({ session: 'a'.repeat(64) }));
      return;
    }
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!isWindows) rmSync(socketPath, { force: true });
});

function concreteOf(template: string): string {
  return template.replace(/\{(docId|blobId|reviewId|attachmentId|versionId|runId|fieldId|groupId)\}/g, '0'.repeat(32));
}

describe('the allowlist and the contract', () => {
  it('accepts every path the contract defines', async () => {
    const bridge = new IpcBridge({ socketPath });
    const document = buildOpenApiDocument() as { paths: Record<string, unknown> };
    const refused: string[] = [];

    for (const template of Object.keys(document.paths)) {
      const path = concreteOf(template);
      const reply = await bridge.forward({ method: 'GET', path }, WINDOW);
      if (reply.status === 404) refused.push(template);
    }

    expect(refused).toEqual([]);
  });

  it('admits no /vault/ route the contract has dropped', async () => {
    const alternation = /vault\\\/\(([^)]+)\)/.exec(ALLOWED_PATH.source);
    expect(alternation, 'the vault alternation is no longer readable from the pattern').not.toBeNull();

    const allowed = alternation![1]!.split('|').map((entry) => entry.replaceAll('\\/', '/'));
    expect(allowed.length).toBeGreaterThan(5);

    const document = buildOpenApiDocument() as { paths: Record<string, unknown> };
    const PREFIX = '/api/v1/vault/';
    const inContract = new Set(
      Object.keys(document.paths)
        .filter((template) => template.startsWith(PREFIX))
        .map((template) => template.slice(PREFIX.length).replace(/\{[A-Za-z]+\}/g, '[0-9a-f]{32}')),
    );
    expect(inContract.size).toBeGreaterThan(5);

    expect([...allowed].filter((entry) => !inContract.has(entry))).toEqual([]);
  });

  it('still refuses a path the contract does not define', async () => {
    const bridge = new IpcBridge({ socketPath });
    for (const path of ['/api/v1/vault', '/api/v1/vault/secrets', '/api/v1/entries/../../etc']) {
      expect((await bridge.forward({ method: 'GET', path }, WINDOW)).status).toBe(404);
    }
  });
});

describe('IpcBridge', () => {
  it('forwards a call and returns status and body', async () => {
    const bridge = new IpcBridge({ socketPath });
    const reply = await bridge.forward({ method: 'GET', path: '/entries' }, WINDOW);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ ok: true });
  });

  it('accepts a path with or without the API prefix', async () => {
    const bridge = new IpcBridge({ socketPath });
    seen.length = 0;
    await bridge.forward({ method: 'GET', path: '/entries' }, WINDOW);
    await bridge.forward({ method: 'GET', path: '/api/v1/entries' }, WINDOW);
    expect(seen.map((s) => s.path)).toEqual(['/api/v1/entries', '/api/v1/entries']);
  });

  it('never returns the session handle to the renderer', async () => {
    const bridge = new IpcBridge({ socketPath });
    const reply = await bridge.forward({
      method: 'POST',
      path: '/vault/unlock',
      body: { path: '/x', password: 'y' },
    }, WINDOW);
    expect(reply.status).toBe(200);
    expect(JSON.stringify(reply.body)).not.toContain('a'.repeat(64));
    expect(reply.body).not.toHaveProperty('session');
  });

  it('attaches the handle it captured to later calls', async () => {
    const bridge = new IpcBridge({ socketPath });
    await bridge.forward({ method: 'POST', path: '/vault/unlock', body: {} }, WINDOW);
    seen.length = 0;
    await bridge.forward({ method: 'GET', path: '/entries' }, WINDOW);
    expect(seen[0]?.session).toBe('a'.repeat(64));
  });

  it('forgets the handle on lock', async () => {
    const bridge = new IpcBridge({ socketPath });
    await bridge.forward({ method: 'POST', path: '/vault/unlock', body: {} }, WINDOW);
    await bridge.forward({ method: 'POST', path: '/vault/lock' }, WINDOW);
    seen.length = 0;
    await bridge.forward({ method: 'GET', path: '/entries' }, WINDOW);
    expect(seen[0]?.session).toBeUndefined();
  });

  it('allows a query string, which the first version silently refused', async () => {
    const bridge = new IpcBridge({ socketPath });
    seen.length = 0;
    expect((await bridge.forward({ method: 'GET', path: '/entries?tag=travel' }, WINDOW)).status).toBe(200);
    expect((await bridge.forward({ method: 'GET', path: '/entries/search?q=rain&limit=5' }, WINDOW)).status).toBe(200);
    expect(seen.map((s) => s.path)).toEqual([
      '/api/v1/entries?tag=travel',
      '/api/v1/entries/search?q=rain&limit=5',
    ]);
  });

  it('carries a permanent delete through unchanged', async () => {
    const bridge = new IpcBridge({ socketPath });
    seen.length = 0;
    const docId = 'ab'.repeat(16);
    expect(
      (await bridge.forward({ method: 'DELETE', path: `/entries/${docId}?permanent=true` }, WINDOW)).status,
    ).toBe(200);
    expect(seen.map((s) => s.path)).toEqual([`/api/v1/entries/${docId}?permanent=true`]);
  });

  it('still refuses a bad route even when it carries a query', async () => {
    const bridge = new IpcBridge({ socketPath });
    seen.length = 0;
    expect((await bridge.forward({ method: 'GET', path: '/admin?x=1' }, WINDOW)).status).toBe(404);
    expect((await bridge.forward({ method: 'GET', path: '/entries/nothex?q=1' }, WINDOW)).status).toBe(404);
    expect(seen).toEqual([]);
  });

  it('refuses a path the contract does not define, without sending it', async () => {
    const bridge = new IpcBridge({ socketPath });
    seen.length = 0;
    for (const path of ['/admin', '/entries/../../etc/passwd', '/api/v2/entries', '/entries/nothex']) {
      const reply = await bridge.forward({ method: 'GET', path }, WINDOW);
      expect(reply.status, path).toBe(404);
    }
    expect(seen).toEqual([]);
  });

  it('refuses encoded traversal, which is how an allowlist gets walked around', async () => {
    const bridge = new IpcBridge({ socketPath });
    seen.length = 0;
    for (const path of ['/entries/%2e%2e/admin', '/entries%2f..%2fadmin', '/entries\\..\\admin']) {
      expect((await bridge.forward({ method: 'GET', path }, WINDOW)).status, path).toBe(404);
    }
    expect(seen).toEqual([]);
  });

  it('allows exactly the contract paths', async () => {
    const bridge = new IpcBridge({ socketPath });
    const docId = 'ab'.repeat(16);
    for (const path of [
      '/vault/status',
      '/vault/unlock',
      '/vault/lock',
      '/vault/password',
      '/entries',
      '/entries/search',
      '/entries/tags',
      '/entries/tags/overview',
      `/entries/${docId}`,
      `/entries/${docId}/restore`,
    ]) {
      expect((await bridge.forward({ method: 'GET', path }, WINDOW)).status, path).toBe(200);
    }
  });

  describe('the session handle is bound to the webContents that obtained it', () => {
    it('refuses another webContents the session it never obtained', async () => {
      const bridge = new IpcBridge({ socketPath });
      await bridge.forward({ method: 'POST', path: '/vault/unlock', body: {} }, WINDOW);

      seen.length = 0;
      const reply = await bridge.forward({ method: 'GET', path: '/entries' }, OTHER);

      expect(reply.status).toBe(401);
      expect(seen).toEqual([]);
    });

    it('answers it in the words a locked vault uses, not words of its own', async () => {
      const bridge = new IpcBridge({ socketPath });
      await bridge.forward({ method: 'POST', path: '/vault/unlock', body: {} }, WINDOW);
      const reply = await bridge.forward({ method: 'GET', path: '/entries' }, OTHER);
      expect(reply.body).toEqual({ error: { code: 'VAULT_LOCKED', message: 'the vault is locked' } });
    });

    it('still serves the webContents that did obtain it', async () => {
      const bridge = new IpcBridge({ socketPath });
      await bridge.forward({ method: 'POST', path: '/vault/unlock', body: {} }, WINDOW);
      seen.length = 0;
      expect((await bridge.forward({ method: 'GET', path: '/entries' }, WINDOW)).status).toBe(200);
      expect(seen[0]?.session).toBe('a'.repeat(64));
    });

    it('lets another webContents unlock while no session is held', async () => {
      const bridge = new IpcBridge({ socketPath });
      expect((await bridge.forward({ method: 'GET', path: '/vault/status' }, OTHER)).status).toBe(200);
    });

    it("lets the main process spend a renderer's session, which is how lock works", async () => {
      const bridge = new IpcBridge({ socketPath });
      await bridge.forward({ method: 'POST', path: '/vault/unlock', body: {} }, WINDOW);
      seen.length = 0;
      expect((await bridge.forward({ method: 'POST', path: '/vault/lock' }, 'main')).status).toBe(200);
      expect(seen[0]?.session).toBe('a'.repeat(64));
      seen.length = 0;
      await bridge.forward({ method: 'GET', path: '/entries' }, WINDOW);
      expect(seen[0]?.session).toBeUndefined();
    });
  });

  it('reports a transport failure as an internal error, not an exception', async () => {
    const bridge = new IpcBridge({ socketPath: socketPathFor('wrenmi-nothing-here') });
    const reply = await bridge.forward({ method: 'GET', path: '/entries' }, WINDOW);
    expect(reply.status).toBe(500);
    expect(JSON.stringify(reply.body)).not.toContain('ENOENT');
  });
});

describe('isLockRequest', () => {
  it('recognises the lock route however it is spelled', () => {
    for (const path of [
      '/vault/lock',
      '/api/v1/vault/lock',
      '/vault/lock?now=1',
      '/api/v1/vault/lock?',
    ]) {
      expect(isLockRequest(path), path).toBe(true);
    }
  });

  it('does not mistake a neighbour for it', () => {
    for (const path of [
      '/vault/unlock',
      '/vault/lock/extra',
      '/vault/export/lock-passphrase',
      '/vault/status?next=/vault/lock',
      '/settings',
    ]) {
      expect(isLockRequest(path), path).toBe(false);
    }
  });
});

describe('work the window must not close during (2026-09-28)', () => {
  it('names the operations that rewrite a vault, and only their POSTs', () => {
    for (const route of ['password', 'rotate-key', 'resize', 'compact', 'destroy', 'import']) {
      expect(isSensitiveRequest('POST', `/api/v1/vault/${route}`)).toBe(true);
    }
    expect(isSensitiveRequest('post', '/vault/rotate-key?x=1')).toBe(true);
    expect(isSensitiveRequest('GET', '/api/v1/vault/password')).toBe(false);
    expect(isSensitiveRequest('POST', '/api/v1/vault/import/preview')).toBe(false);
    expect(isSensitiveRequest('POST', '/api/v1/vault/verify-password')).toBe(false);
    expect(isSensitiveRequest('POST', '/api/v1/vault/lock')).toBe(false);
    expect(isSensitiveRequest('POST', '/api/v1/entries')).toBe(false);
  });

  it('is busy while one is running, and not once it has answered', async () => {
    const bridge = new IpcBridge({ socketPath });
    expect(bridge.busy).toBe(false);
    const running = bridge.forward({ method: 'POST', path: '/vault/rotate-key?hold', body: {} }, WINDOW);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    expect(bridge.busy).toBe(true);

    await bridge.forward({ method: 'GET', path: '/entries' }, WINDOW);
    expect(bridge.busy).toBe(true);

    held.shift()?.();
    await running;
    expect(bridge.busy).toBe(false);
  });
});

describe('isPollRequest', () => {
  it('recognises the key-status poll however it is spelled', () => {
    for (const path of ['/vault/unlock/progress', '/api/v1/vault/unlock/progress', '/vault/unlock/progress?x=1']) {
      expect(isPollRequest('GET', path), path).toBe(true);
      expect(isPollRequest('get', path), path).toBe(true);
    }
  });

  it('counts everything else as use', () => {
    expect(isPollRequest('POST', '/vault/unlock/progress')).toBe(false);
    for (const path of ['/vault/unlock', '/vault/keys', '/entries', '/settings', '/vault/status?next=/vault/unlock/progress']) {
      expect(isPollRequest('GET', path), path).toBe(false);
    }
  });
});
