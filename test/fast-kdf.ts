import { vi } from 'vitest';

import { ascii, hkdfSha512, type Argon2idFn } from '@wrenmi/core';

const fastArgon2id: Argon2idFn = async (password, salt, params) =>
  Promise.resolve(
    hkdfSha512(
      Uint8Array.from([...password, ...salt]),
      ascii(`fast-kdf/${String(params.m)}/${String(params.t)}/${String(params.p)}`),
      params.dkLen,
    ),
  );

vi.mock('../packages/container/src/argon2.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../packages/container/src/argon2.js')>()),
  loadArgon2id: async (): Promise<Argon2idFn> => Promise.resolve(fastArgon2id),
}));
