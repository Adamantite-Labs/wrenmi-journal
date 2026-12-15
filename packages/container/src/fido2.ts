import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertAddonCurrent } from './addon-version.js';

export interface Fido2Device {
  readonly path: string;
  readonly manufacturer: string;
  readonly product: string;
  readonly vendorId: number;
  readonly productId: number;
}

export interface Fido2Info {
  readonly versions: readonly string[];
  readonly extensions: readonly string[];
  readonly options: Readonly<Record<string, boolean>>;
  readonly aaguid: Uint8Array;
  readonly maxCredentialIdLength: number;
  readonly maxCredentialCountInList: number;
  readonly residentRemaining: number;
}

export interface Fido2Candidate {
  readonly rpId: string;
  readonly credentialId: Uint8Array;
}

export interface Fido2Addon {
  list(): Promise<Fido2Device[]>;
  info(path: string): Promise<Fido2Info>;
  makeCredential(
    path: string,
    rpId: string,
    userId: Uint8Array,
    clientDataHash: Uint8Array,
    pin: string | null,
  ): Promise<Uint8Array>;
  checkEach(
    path: string,
    rpIds: readonly string[],
    clientDataHash: Uint8Array,
    ids: readonly Uint8Array[],
  ): Promise<number>;
  hmacSecret(
    path: string,
    rpId: string,
    clientDataHash: Uint8Array,
    id: Uint8Array,
    salt: Uint8Array,
    pin: string | null,
  ): Promise<Uint8Array>;
  verifyPin(path: string, rpId: string, clientDataHash: Uint8Array, id: Uint8Array, pin: string): Promise<true>;
  status(): Fido2Status;
  version(): string;
  readonly sourceHash?: string;
  elevated?(): boolean;
  launchElevated?(file: string, parameters: string): Promise<number>;
  askAgain?(): void;
}

export interface Fido2Status {
  readonly waitingForTouch: boolean;
  readonly pin: 'unasked' | 'accepted' | 'refused';
}

export class Fido2Error extends Error {
  constructor(
    readonly code: string,
    readonly fidoCode: number,
  ) {
    super(code);
    this.name = 'Fido2Error';
  }
}

export const FIDO2_MAX_CANDIDATES = 64;

export const HMAC_SALT_BYTES = 32;

export function fido2AddonPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'Release', 'wrenmi_fido2.node');
}

const require = createRequire(import.meta.url);
let cached: Fido2Addon | null | undefined;

function loadAt(path: string): Fido2Addon | null {
  let loaded: Fido2Addon;
  try {
    loaded = require(path) as Fido2Addon;
  } catch {
    return null;
  }
  assertAddonCurrent(loaded, path);
  return loaded;
}

export function loadFido2Addon(path?: string): Fido2Addon | null {
  return path === undefined ? addon() : loadAt(path);
}

function addon(): Fido2Addon | null {
  if (cached === undefined) cached = loadAt(fido2AddonPath());
  return cached;
}

async function call<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const e = error as { code?: unknown; fidoCode?: unknown };
    if (typeof e.code === 'string' && typeof e.fidoCode === 'number') {
      throw new Fido2Error(e.code, e.fidoCode);
    }
    throw error;
  }
}

const clientDataHash = (): Uint8Array => new Uint8Array(randomBytes(32));

export interface Fido2 {
  readonly libraryVersion: string;
  list(): Promise<Fido2Device[]>;
  info(path: string): Promise<Fido2Info>;
  makeCredential(options: {
    readonly path: string;
    readonly rpId: string;
    readonly pin: string | null;
  }): Promise<Uint8Array>;
  checkEach(path: string, candidates: readonly Fido2Candidate[]): Promise<number>;
  hmacSecret(options: {
    readonly path: string;
    readonly rpId: string;
    readonly credentialId: Uint8Array;
    readonly salt: Uint8Array;
    readonly pin: string | null;
  }): Promise<Uint8Array>;
  verifyPin(options: { readonly path: string; readonly rpId: string; readonly credentialId: Uint8Array; readonly pin: string }): Promise<void>;
  status(): Fido2Status;
  askWindowsAgain?(): void;
}

export const KEY_NOT_ANSWERING = 'WJ_KEY_NOT_ANSWERING';
const ANSWER_WITHIN_MS = 5_000;

export function loadFido2(path?: string): Fido2 | null {
  const a = loadFido2Addon(path);
  return a === null ? null : fido2Over(answeringInTime(a));
}

// A key that stops answering can hold a call for good, and each call holds one of Node's few worker threads.
// So whoever asks the same question shares one call, and nobody waits for it past the limit.
export function answeringInTime(a: Fido2Addon, withinMs = ANSWER_WITHIN_MS): Fido2Addon {
  const asked = new Map<string, { readonly answer: Promise<unknown>; readonly since: number }>();
  const ask = <T>(question: string, work: () => Promise<T>): Promise<T> => {
    let open = asked.get(question);
    if (open === undefined) {
      const answer = work();
      open = { answer, since: performance.now() };
      asked.set(question, open);
      const done = (): void => void asked.delete(question);
      answer.then(done, done);
    }
    const { answer, since } = open;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Fido2Error(KEY_NOT_ANSWERING, -1)),
        Math.max(0, since + withinMs - performance.now()),
      );
      (answer as Promise<T>).then(resolve, reject).finally(() => clearTimeout(timer));
    });
  };
  return Object.create(a, {
    list: { value: () => ask('list', () => a.list()) },
    info: { value: (path: string) => ask(`info ${path}`, () => a.info(path)) },
  }) as Fido2Addon;
}

export function fido2Over(a: Fido2Addon): Fido2 {
  return {
    libraryVersion: a.version(),
    list: () => call(() => a.list()),
    info: (path) => call(() => a.info(path)),
    makeCredential: ({ path, rpId, pin }) =>
      call(() => a.makeCredential(path, rpId, new Uint8Array(randomBytes(16)), clientDataHash(), pin)),
    checkEach: (path, candidates) => {
      if (candidates.length === 0) return Promise.resolve(-1);
      if (candidates.length > FIDO2_MAX_CANDIDATES) {
        return Promise.reject(new RangeError(`at most ${String(FIDO2_MAX_CANDIDATES)} candidates`));
      }
      return call(() =>
        a.checkEach(
          path,
          candidates.map((c) => c.rpId),
          clientDataHash(),
          candidates.map((c) => c.credentialId),
        ),
      );
    },
    hmacSecret: ({ path, rpId, credentialId, salt, pin }) => {
      if (salt.length !== HMAC_SALT_BYTES) {
        return Promise.reject(new RangeError(`salt must be ${String(HMAC_SALT_BYTES)} bytes`));
      }
      return call(() => a.hmacSecret(path, rpId, clientDataHash(), credentialId, salt, pin));
    },
    verifyPin: async ({ path, rpId, credentialId, pin }) => {
      await call(() => a.verifyPin(path, rpId, clientDataHash(), credentialId, pin));
    },
    status: () => a.status(),
    ...(a.askAgain === undefined ? {} : { askWindowsAgain: () => a.askAgain!() }),
  };
}
