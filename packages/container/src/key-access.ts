import { randomBytes } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
// eslint-disable-next-line no-restricted-imports
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';

import type { Fido2Addon, Fido2Device, Fido2Info, Fido2Status } from './fido2.js';

export { loadFido2Addon } from './fido2.js';

export function keyAccessPipe(id: string): string {
  return process.platform === 'win32' ? `\\\\.\\pipe\\wrenmi-key-${id}` : join(tmpdir(), `wrenmi-key-${id}.sock`);
}

const PIPE_ID = /^[0-9a-f]{32}$/;
const TOKEN = /^[0-9a-f]{64}$/;

const MAX_LINE = 64 * 1024;
const MAX_BYTES = 1024;
const MAX_ITEMS = 64;
const MAX_TEXT = 512;

type Wire = null | boolean | number | string | Wire[] | { [key: string]: Wire };

function encode(value: unknown): Wire {
  if (value instanceof Uint8Array) return { $b: Buffer.from(value).toString('base64') };
  if (Array.isArray(value)) return value.map(encode);
  if (value !== null && typeof value === 'object') {
    const out: { [key: string]: Wire } = {};
    for (const [k, v] of Object.entries(value)) out[k] = encode(v);
    return out;
  }
  return value as Wire;
}

function decode(value: Wire): unknown {
  if (Array.isArray(value)) return value.map(decode);
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === '$b' && typeof value['$b'] === 'string') {
      return new Uint8Array(Buffer.from(value['$b'], 'base64'));
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = decode(v);
    return out;
  }
  return value;
}

function lines(stream: Duplex, onLine: (message: Wire) => void, onBad: () => void): void {
  let pending = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    pending += chunk;
    if (pending.length > MAX_LINE && !pending.includes('\n')) {
      onBad();
      return;
    }
    let at: number;
    while ((at = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, at);
      pending = pending.slice(at + 1);
      if (line.length > MAX_LINE) {
        onBad();
        return;
      }
      let message: Wire;
      try {
        message = JSON.parse(line) as Wire;
      } catch {
        onBad();
        return;
      }
      onLine(message);
    }
  });
}

function send(stream: Duplex, message: unknown): void {
  stream.write(`${JSON.stringify(encode(message))}\n`);
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_TEXT;
const isPin = (v: unknown): v is string | null => v === null || (typeof v === 'string' && v.length <= 255);
const isBytes = (v: unknown): v is Uint8Array => v instanceof Uint8Array && v.length <= MAX_BYTES;
const isList = <T>(v: unknown, each: (x: unknown) => x is T): v is T[] =>
  Array.isArray(v) && v.length <= MAX_ITEMS && v.every(each);

const OPERATIONS: Record<string, (args: unknown[]) => boolean> = {
  list: (a) => a.length === 0,
  info: (a) => a.length === 1 && isText(a[0]),
  makeCredential: (a) => a.length === 5 && isText(a[0]) && isText(a[1]) && isBytes(a[2]) && isBytes(a[3]) && isPin(a[4]),
  checkEach: (a) =>
    a.length === 4 && isText(a[0]) && isList(a[1], isText) && isBytes(a[2]) && isList(a[3], isBytes) && a[1].length === a[3].length,
  hmacSecret: (a) =>
    a.length === 6 && isText(a[0]) && isText(a[1]) && isBytes(a[2]) && isBytes(a[3]) && isBytes(a[4]) && isPin(a[5]),
  verifyPin: (a) =>
    a.length === 5 && isText(a[0]) && isText(a[1]) && isBytes(a[2]) && isBytes(a[3]) && typeof a[4] === 'string' && a[4].length <= 255,
};

export const KEY_ACCESS_OPERATIONS: readonly string[] = Object.freeze(Object.keys(OPERATIONS));

export function serveKeyAccess(
  stream: Duplex,
  addon: Pick<Fido2Addon, 'list' | 'info' | 'makeCredential' | 'checkEach' | 'hmacSecret' | 'verifyPin' | 'status'>,
  tokens: { readonly fromHelper: string; readonly fromApp: string },
): Promise<void> {
  return new Promise((resolve, reject) => {
    let trusted = false;
    let lastStatus = '';
    const passOnStatus = (): void => {
      const status = addon.status();
      const now = JSON.stringify(status);
      if (now !== lastStatus) {
        lastStatus = now;
        send(stream, { status });
      }
    };
    const watch = setInterval(() => {
      if (trusted) passOnStatus();
    }, 50);
    const end = (error?: Error): void => {
      clearInterval(watch);
      stream.destroy();
      if (error === undefined) resolve();
      else reject(error);
    };
    stream.on('close', () => end());
    stream.on('error', () => end());
    lines(
      stream,
      (message) => {
        const m = message as { hello?: unknown; id?: unknown; op?: unknown; args?: unknown };
        if (!trusted) {
          if (m.hello !== tokens.fromApp) {
            end(new Error('the other end of the pipe is not the application'));
            return;
          }
          trusted = true;
          return;
        }
        const id = m.id;
        if (typeof id !== 'number' || !Number.isSafeInteger(id)) return;
        const op = typeof m.op === 'string' ? m.op : '';
        const args = Array.isArray(m.args) ? (decode(m.args as Wire) as unknown[]) : null;
        const check = Object.hasOwn(OPERATIONS, op) ? OPERATIONS[op] : undefined;
        if (check === undefined || args === null || !check(args)) {
          send(stream, { id, error: { message: 'refused', code: 'WJ_KEY_ACCESS_REFUSED_REQUEST' } });
          return;
        }
        const run = (addon as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[op]!;
        run.apply(addon, args).then(
          (value) => {
            passOnStatus();
            send(stream, { id, value });
          },
          (error: unknown) => {
            passOnStatus();
            const e = error as { message?: unknown; code?: unknown; fidoCode?: unknown };
            send(stream, {
              id,
              error: {
                message: typeof e.message === 'string' ? e.message : 'failed',
                ...(typeof e.code === 'string' ? { code: e.code } : {}),
                ...(typeof e.fidoCode === 'number' ? { fidoCode: e.fidoCode } : {}),
              },
            });
          },
        );
      },
      () => end(new Error('a message that is not one')),
    );
    send(stream, { hello: tokens.fromHelper });
  });
}

export type KeyAccessLaunch = (request: {
  readonly pipeId: string;
  readonly fromHelper: string;
  readonly fromApp: string;
  readonly pid: number;
}) => Promise<void>;

export interface KeyAccessOptions {
  readonly launch: KeyAccessLaunch;
  readonly version: string;
  readonly sourceHash?: string;
  readonly arriveWithinMs?: number;
}

export const KEY_ACCESS_REFUSED = 'WJ_KEY_ACCESS_REFUSED';
export const KEY_ACCESS_FAILED = 'WJ_KEY_ACCESS_FAILED';

const IDLE: Fido2Status = { waitingForTouch: false, pin: 'unasked' };

class KeyAccessError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly fidoCode = -1,
  ) {
    super(message);
  }
}

export function keyAccessAddon(options: KeyAccessOptions): Fido2Addon {
  let connection: Promise<Socket> | undefined;
  let refused = false;
  let status: Fido2Status = IDLE;
  let nextId = 1;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  const connect = (): Promise<Socket> => {
    const pipeId = randomBytes(16).toString('hex');
    const fromHelper = randomBytes(32).toString('hex');
    const fromApp = randomBytes(32).toString('hex');
    return new Promise<Socket>((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      const server: Server = createServer({ allowHalfOpen: false });
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        server.close();
        reject(error);
      };
      server.on('connection', (socket) => {
        if (settled) {
          socket.destroy();
          return;
        }
        let first = true;
        lines(
          socket,
          (message) => {
            const m = message as { hello?: unknown; id?: unknown; value?: unknown; error?: unknown; status?: unknown };
            if (first) {
              first = false;
              if (m.hello !== fromHelper || settled) {
                socket.destroy();
                return;
              }
              settled = true;
              if (timer !== undefined) clearTimeout(timer);
              server.close();
              send(socket, { hello: fromApp });
              socket.on('close', () => {
                connection = undefined;
                status = IDLE;
                for (const [, w] of waiting) w.reject(new KeyAccessError(KEY_ACCESS_FAILED, 'the key helper went away'));
                waiting.clear();
              });
              resolve(socket);
              return;
            }
            if (m.status !== undefined) {
              const s = decode(m.status as Wire) as Fido2Status;
              status = { waitingForTouch: s.waitingForTouch === true, pin: s.pin };
              return;
            }
            if (typeof m.id !== 'number') return;
            const w = waiting.get(m.id);
            if (w === undefined) return;
            waiting.delete(m.id);
            if (m.error !== undefined) {
              const e = m.error as { message?: string; code?: string; fidoCode?: number };
              w.reject(
                Object.assign(new Error(e.message ?? 'failed'), {
                  ...(e.code === undefined ? {} : { code: e.code }),
                  ...(e.fidoCode === undefined ? {} : { fidoCode: e.fidoCode }),
                }),
              );
            } else w.resolve(decode(m.value as Wire));
          },
          () => socket.destroy(),
        );
        socket.on('error', () => socket.destroy());
      });
      server.on('error', (error) => fail(new KeyAccessError(KEY_ACCESS_FAILED, `the key pipe: ${error.message}`)));
      server.listen(keyAccessPipe(pipeId), () => {
        options.launch({ pipeId, fromHelper, fromApp, pid: process.pid }).then(
          () => {
            timer = setTimeout(
              () => fail(new KeyAccessError(KEY_ACCESS_FAILED, 'the key helper did not arrive')),
              options.arriveWithinMs ?? 30_000,
            );
          },
          (error: unknown) => {
            const code = (error as { code?: unknown }).code;
            if (code === 'WJ_ELEVATION_REFUSED') refused = true;
            fail(
              new KeyAccessError(
                code === 'WJ_ELEVATION_REFUSED' ? KEY_ACCESS_REFUSED : KEY_ACCESS_FAILED,
                error instanceof Error ? error.message : String(error),
              ),
            );
          },
        );
      });
    });
  };

  const request = async (op: string, args: unknown[]): Promise<unknown> => {
    if (refused && connection === undefined) {
      throw new KeyAccessError(KEY_ACCESS_REFUSED, "Windows' permission was not given");
    }
    connection ??= connect().catch((error: unknown) => {
      connection = undefined;
      throw error;
    });
    const socket = await connection;
    const id = nextId++;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      send(socket, { id, op, args });
    });
  };

  return {
    list: () => request('list', []) as Promise<Fido2Device[]>,
    info: (path) => request('info', [path]) as Promise<Fido2Info>,
    makeCredential: (...a) => request('makeCredential', a) as Promise<Uint8Array>,
    checkEach: (...a) => request('checkEach', a) as Promise<number>,
    hmacSecret: (...a) => request('hmacSecret', a) as Promise<Uint8Array>,
    verifyPin: (...a) => request('verifyPin', a) as Promise<true>,
    status: () => status,
    askAgain: () => {
      refused = false;
    },
    version: () => options.version,
    ...(options.sourceHash === undefined ? {} : { sourceHash: options.sourceHash }),
  };
}

export function parseKeyAccessArgs(argv: readonly string[]):
  | { readonly pipeId: string; readonly fromHelper: string; readonly fromApp: string; readonly pid: number }
  | null {
  if (argv.length !== 4) return null;
  const [pipeId, fromHelper, fromApp, pidText] = argv as [string, string, string, string];
  if (!PIPE_ID.test(pipeId) || !TOKEN.test(fromHelper) || !TOKEN.test(fromApp) || !/^\d{1,10}$/.test(pidText)) return null;
  return { pipeId, fromHelper, fromApp, pid: Number(pidText) };
}
