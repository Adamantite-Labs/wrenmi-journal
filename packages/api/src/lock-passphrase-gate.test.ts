import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { ApiFailure, type RequestContext } from './router.js';
import { buildRoutes } from './routes.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = join(here, '..', 'build', 'test-scratch');
mkdirSync(scratch, { recursive: true });
const workspace = mkdtempSync(join(scratch, 'archive-route-'));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

const locked = (): VaultSessionManager =>
  new VaultSessionManager(() => Promise.resolve(new Uint8Array(32)));

function handlerFor(method: string, path: string) {
  const found = buildRoutes(locked()).match(method, path);
  if (found === null) throw new Error(`no route ${method} ${path}`);
  return found.route.handler;
}

async function refusalOf(
  handler: (ctx: RequestContext) => unknown,
  ctx: RequestContext,
): Promise<unknown> {
  try {
    await handler(ctx);
    return undefined;
  } catch (error: unknown) {
    return error;
  }
}

function withoutSession(body: unknown): RequestContext {
  return {
    method: 'POST',
    path: '/whatever',
    params: {},
    query: new URLSearchParams(),
    headers: {},
    body,
  };
}

describe('POST /vault/export/lock-passphrase', () => {
  it('refuses without a session, and the first version only looked as if it did', async () => {
    const handler = handlerFor('POST', '/vault/export/lock-passphrase');
    const failure = await refusalOf(handler, withoutSession({}));

    expect(failure).toBeInstanceOf(ApiFailure);
    expect((failure as ApiFailure).code).toBe('VAULT_LOCKED');
  });
});
