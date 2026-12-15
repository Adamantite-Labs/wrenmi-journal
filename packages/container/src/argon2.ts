import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { assertArgon2idConformance, type Argon2idFn } from '@wrenmi/core';

import { assertAddonCurrent } from './addon-version.js';

interface Argon2Addon {
  argon2id(
    password: Uint8Array,
    salt: Uint8Array,
    m: number,
    t: number,
    p: number,
    dkLen: number,
  ): Promise<Uint8Array>;
  buildVariant(): string;
}

const require = createRequire(import.meta.url);

function addonPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, '..', 'build', 'Release', 'wrenmi_argon2.node');
}

let cached: Argon2Addon | undefined;

export function loadArgon2Addon(): Argon2Addon {
  if (cached !== undefined) return cached;
  const path = addonPath();
  let loaded: Argon2Addon;
  try {
    loaded = require(path) as Argon2Addon;
  } catch (error) {
    throw new Error(
      `native Argon2id addon not found at ${path}. ` +
        'Run: npm run fetch:argon2 && npm run build:addon -w @wrenmi/container',
      { cause: error },
    );
  }
  assertAddonCurrent(loaded, path);
  cached = loaded;
  return cached;
}

export function argon2BuildVariant(): string {
  return loadArgon2Addon().buildVariant();
}

export async function loadArgon2id(): Promise<Argon2idFn> {
  const addon = loadArgon2Addon();
  const fn: Argon2idFn = (password, salt, params) =>
    addon.argon2id(password, salt, params.m, params.t, params.p, params.dkLen);
  await assertArgon2idConformance(fn);
  return fn;
}
