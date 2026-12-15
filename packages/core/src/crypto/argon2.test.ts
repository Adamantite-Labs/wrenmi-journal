import { describe, expect, it, vi } from 'vitest';

import { ascii } from './bytes.js';

import {
  ARGON2ID_PARAMS,
  KEY_BYTES,
  deriveKpw,
  type Argon2idFn,
} from './argon2.js';

function stubArgon2id(): Argon2idFn & { calls: { m: number; t: number; p: number }[] } {
  const calls: { m: number; t: number; p: number }[] = [];
  const fn = vi.fn(async (_password: Uint8Array, _salt: Uint8Array, params) => {
    calls.push({ m: params.m, t: params.t, p: params.p });
    const out = new Uint8Array(params.dkLen);
    out[0] = params.m & 0xff;
    out[1] = params.t;
    out[2] = params.p;
    return out;
  }) as unknown as Argon2idFn & { calls: typeof calls };
  fn.calls = calls;
  return fn;
}

const PASSWORD = ascii('correct horse battery staple');
const FILE_SALT = new Uint8Array(16).fill(7);

describe('the Argon2id parameters', () => {
  it('are 1 GiB, 5 iterations and 4 lanes, and cannot be changed at runtime', () => {
    expect(ARGON2ID_PARAMS).toEqual({ m: 1024 * 1024, t: 5, p: 4 });
    expect(Object.isFrozen(ARGON2ID_PARAMS)).toBe(true);
  });
});

describe('deriveKpw', () => {
  it('derives once, under those parameters, whatever the password', async () => {
    const argon2id = stubArgon2id();
    expect(await deriveKpw(argon2id, PASSWORD, FILE_SALT)).toHaveLength(KEY_BYTES);
    await deriveKpw(argon2id, ascii('wrong'), FILE_SALT);
    expect(argon2id.calls).toEqual([ARGON2ID_PARAMS, ARGON2ID_PARAMS]);
  });

  it('rejects an implementation returning the wrong key length', async () => {
    const short: Argon2idFn = async () => new Uint8Array(16);
    await expect(deriveKpw(short, PASSWORD, FILE_SALT)).rejects.toThrow(/returned 16 bytes/);
  });

  it('passes on a failure', async () => {
    const failing: Argon2idFn = async () => {
      throw new Error('out of memory');
    };
    await expect(deriveKpw(failing, PASSWORD, FILE_SALT)).rejects.toThrow(/out of memory/);
  });
});
