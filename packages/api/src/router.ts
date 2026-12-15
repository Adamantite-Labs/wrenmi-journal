import type { IncomingMessage, ServerResponse } from 'node:http';

import { API_BASE, type ApiError, type ErrorCode } from '@wrenmi/api-contract';

export const MAX_BODY_BYTES = 8 * 1024 * 1024;

export const MAX_FILE_BODY_BYTES = 41 * 1024 * 1024;

const FILE_ROUTES = new Set(['POST /attachments', 'POST /attachments/replace']);

function bodyLimit(method: string | undefined, path: string): number | null {
  if (method !== 'POST' && method !== 'PATCH' && method !== 'PUT') return null;
  return FILE_ROUTES.has(`${method} ${path}`) ? MAX_FILE_BODY_BYTES : MAX_BODY_BYTES;
}

function routeOf(req: IncomingMessage): { url: URL; path: string } {
  const url = new URL(req.url ?? '/', 'http://wrenmi.invalid');
  return { url, path: url.pathname.startsWith(API_BASE) ? url.pathname.slice(API_BASE.length) : url.pathname };
}

export interface RequestContext {
  readonly method: string;
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface ApiResponse {
  readonly status: number;
  readonly body: unknown;
}

export type Handler = (ctx: RequestContext) => ApiResponse | Promise<ApiResponse>;

interface Route {
  readonly method: string;
  readonly pattern: string;
  readonly segments: readonly string[];
  readonly handler: Handler;
}

export interface RegisteredRoute {
  readonly method: string;
  readonly pattern: string;
}

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = 'ApiFailure';
  }
}

export function errorBody(code: ErrorCode, message: string): ApiError {
  return { error: { code, message } };
}

export class Router {
  readonly #routes: Route[] = [];
  #settled: (() => void) | undefined;
  #unexpected: ((pattern: string, error: unknown) => ApiFailure | undefined) | undefined;

  onSettled(run: () => void): this {
    this.#settled = run;
    return this;
  }

  onUnexpected(run: (pattern: string, error: unknown) => ApiFailure | undefined): this {
    this.#unexpected = run;
    return this;
  }

  add(method: string, pattern: string, handler: Handler): this {
    this.#routes.push({
      method: method.toUpperCase(),
      pattern,
      segments: pattern.split('/').filter((s) => s !== ''),
      handler,
    });
    return this;
  }

  get routes(): readonly RegisteredRoute[] {
    return this.#routes.map((route) => ({ method: route.method, pattern: route.pattern }));
  }

  match(method: string, path: string): { route: Route; params: Record<string, string> } | null {
    const parts = path.split('/').filter((s) => s !== '');
    for (const route of this.#routes) {
      if (route.method !== method.toUpperCase()) continue;
      if (route.segments.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let matched = true;
      for (let i = 0; i < route.segments.length; i++) {
        const segment = route.segments[i]!;
        if (segment.startsWith(':')) {
          params[segment.slice(1)] = decodeURIComponent(parts[i]!);
        } else if (segment !== parts[i]) {
          matched = false;
          break;
        }
      }
      if (matched) return { route, params };
    }
    return null;
  }

  handleContinue(req: IncomingMessage, res: ServerResponse): void {
    req.on('error', () => undefined);
    res.on('error', () => undefined);
    let declared = Number.NaN;
    let limit: number | null = null;
    try {
      declared = Number(req.headers['content-length']);
      limit = bodyLimit(req.method, routeOf(req).path);
    } catch { /* ignored */ }
    if (limit !== null && Number.isFinite(declared) && declared > limit) {
      send(res, 413, errorBody('INVALID_REQUEST', 'request body too large'), req);
      return;
    }
    res.writeContinue();
    void this.handle(req, res);
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    req.on('error', () => undefined);
    res.on('error', () => undefined);
    let pattern = '';
    try {
      const { url, path } = routeOf(req);

      const found = this.match(req.method ?? 'GET', path);
      if (found === null) {
        send(res, 404, errorBody('NOT_FOUND', 'no such endpoint'));
        return;
      }
      pattern = `${found.route.method} ${found.route.pattern}`;

      let body: unknown;
      const limit = bodyLimit(req.method, path);
      if (limit !== null) body = await readJsonBody(req, limit);

      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') headers[name.toLowerCase()] = value;
      }

      const result = await found.route.handler({
        method: req.method ?? 'GET',
        path,
        params: found.params,
        query: url.searchParams,
        headers,
        body,
      });
      if (result.status < 400) {
        try {
          this.#settled?.();
        } catch { /* ignored */ }
      }
      send(res, result.status, result.body);
    } catch (error) {
      if (error instanceof ApiFailure && error.cause === undefined) {
        send(res, error.status, errorBody(error.code, error.message), req);
        return;
      }
      let answer: ApiFailure | undefined;
      try {
        answer = error instanceof ApiFailure ? error : undefined;
        answer = this.#unexpected?.(pattern, error) ?? answer;
      } catch { /* ignored */ }
      if (answer !== undefined) {
        send(res, answer.status, errorBody(answer.code, answer.message), req);
        return;
      }
      send(res, 500, errorBody('INTERNAL', 'internal error'), req);
    }
  }
}

function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  req?: IncomingMessage,
): void {
  const payload = Buffer.from(JSON.stringify(body ?? null), 'utf8');
  const unconsumed = req !== undefined && !req.readableEnded;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(payload.byteLength),
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    ...(unconsumed ? { connection: 'close' } : {}),
  });
  res.end(payload, () => {
    if (unconsumed) req.destroy();
  });
}

async function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    total += buffer.byteLength;
    if (total > limit) {
      throw new ApiFailure(413, 'INVALID_REQUEST', 'request body too large');
    }
    chunks.push(buffer);
  }
  if (total === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ApiFailure(400, 'INVALID_REQUEST', 'body is not valid JSON');
  }
}
