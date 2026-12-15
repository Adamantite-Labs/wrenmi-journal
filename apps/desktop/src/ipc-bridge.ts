import { request } from 'node:http';

import { SESSION_HEADER, sendBody } from '@wrenmi/api';

import type { ApiReply, ApiRequest } from './ipc-contract.js';

export const ALLOWED_PATH =
  /^\/api\/v1\/(keys\/present|keys\/check|keys\/ask-again|vault\/(status|unlock|unlock\/progress|lock|password|verify-password|keys|keys\/prepare|keys\/remove|keys\/touch-only|keys\/name|recovery|recovery\/draft|recovery\/draft\/discard|recovery\/remove|recovery\/password|rotate-key|creation-options|name-advice|destination-check|kept-copies|create|create\/progress|create\/draft|create\/draft\/key|create\/draft\/key\/remove|create\/draft\/words|create\/draft\/words\/remove|create\/draft\/discard|usage|resize|compact|verify|backup\/hold|backup\/release|destroy|export|export\/lock-passphrase|import|import\/preview|import\/identify|import\/review\/close|import\/review\/[0-9a-f]{32}\/attachments\/[0-9a-f]{32}|import\/runs|import\/runs\/[0-9a-f]{32}\/undo|import\/waiting|import\/waiting\/connect)|entries(\/search|\/versions(\/by-entry)?|\/trash\/usage|\/tags(\/overview|\/usage|\/delete|\/rename|\/colour|\/icon)?|\/[0-9a-f]{32}(\/restore|\/notebook|\/dates|\/markdown|\/document|\/sections|\/icon|\/versions(\/[0-9a-f]{32}(\/restore)?)?)?)?|markdown\/document|notebooks(\/[0-9a-f]{32}(\/contents|\/restore|\/purge|\/dissolve|\/icon|\/place)?)?|fields(\/order|\/roles|\/[0-9a-f]{32}(\/usage)?)?|pins(\/groups(\/[0-9a-f]{32})?|\/move|\/colour|\/icon|\/[0-9a-f]{32})?|attachments(\/delete|\/scrub|\/replace|\/repack|\/[0-9a-f]{32}(\/entries|\/about|\/name|\/details|\/metadata)?)?|trash\/empty|settings|spelling|diagnostics)$/;

export type RequestOrigin = number | 'main';

export function isLockRequest(path: string): boolean {
  return path.split('?')[0]!.endsWith('/vault/lock');
}

export function isPollRequest(method: string, path: string): boolean {
  return method.toUpperCase() === 'GET' && path.split('?')[0]!.endsWith('/vault/unlock/progress');
}

export function isSensitiveRequest(method: string, path: string): boolean {
  if (method.toUpperCase() !== 'POST') return false;
  const route = path.split('?')[0]!;
  return /\/vault\/(password|rotate-key|resize|compact|destroy|import|keys|keys\/remove|keys\/touch-only|recovery|recovery\/remove|recovery\/password)$/.test(route);
}

interface BoundSession {
  readonly handle: string;
  readonly owner: RequestOrigin;
}

export interface BridgeOptions {
  readonly socketPath: string;
  readonly onSession?: (handle: string) => void;
}

export class IpcBridge {
  #session: BoundSession | undefined;
  #sensitive = 0;

  constructor(private readonly options: BridgeOptions) {}

  get busy(): boolean {
    return this.#sensitive > 0;
  }

  clearSession(): void {
    this.#session = undefined;
  }

  async forward(message: ApiRequest, from: RequestOrigin): Promise<ApiReply> {
    const path = normalise(message.path);
    if (path === null) {
      return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'no such endpoint' } } };
    }
    const queryAt = path.indexOf('?');
    const route = queryAt === -1 ? path : path.slice(0, queryAt);
    if (!ALLOWED_PATH.test(route)) {
      return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'no such endpoint' } } };
    }

    if (this.#session !== undefined && !ownsSession(this.#session, from)) {
      return { status: 401, body: { error: { code: 'VAULT_LOCKED', message: 'the vault is locked' } } };
    }

    const payload =
      message.body === undefined ? undefined : Buffer.from(JSON.stringify(message.body), 'utf8');
    const headers: Record<string, string> = {};
    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(payload.byteLength);
    }
    if (this.#session !== undefined) headers[SESSION_HEADER] = this.#session.handle;

    const sensitive = isSensitiveRequest(message.method, route);
    if (sensitive) this.#sensitive += 1;
    const reply = await new Promise<ApiReply>((resolve) => {
      const req = request(
        { socketPath: this.options.socketPath, path, method: message.method, headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({ status: res.statusCode ?? 0, body: parseJson(text) });
          });
        },
      );
      req.on('error', () =>
        resolve({ status: 500, body: { error: { code: 'INTERNAL', message: 'internal error' } } }),
      );
      sendBody(req, payload);
    }).finally(() => {
      if (sensitive) this.#sensitive -= 1;
    });

    this.#captureSession(reply, from);
    return this.#redact(path, reply);
  }

  #captureSession(reply: ApiReply, from: RequestOrigin): void {
    const body = reply.body;
    if (typeof body === 'object' && body !== null && 'session' in body) {
      const handle = (body as { session?: unknown }).session;
      if (typeof handle === 'string') {
        this.#session = { handle, owner: from };
        this.options.onSession?.(handle);
      }
    }
  }

  #redact(path: string, reply: ApiReply): ApiReply {
    if (isLockRequest(path)) this.clearSession();
    const body = reply.body;
    if (typeof body === 'object' && body !== null && 'session' in body) {
      const rest = { ...(body as Record<string, unknown>) };
      delete rest['session'];
      return { status: reply.status, body: rest };
    }
    return reply;
  }
}

function ownsSession(session: BoundSession, from: RequestOrigin): boolean {
  return from === 'main' || session.owner === from;
}

function parseJson(text: string): unknown {
  if (text === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function normalise(path: string): string | null {
  if (!path.startsWith('/')) return null;
  if (path.includes('..') || path.includes('%2e') || path.includes('%2E')) return null;
  if (path.includes('%2f') || path.includes('%2F') || path.includes('\\')) return null;
  return path.startsWith('/api/v1') ? path : `/api/v1${path}`;
}
