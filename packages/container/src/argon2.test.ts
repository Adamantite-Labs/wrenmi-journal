import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { checkArgon2idConformance, deriveKpw } from '@wrenmi/core';

const addonBuilt = existsSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'Release', 'wrenmi_argon2.node'),
);

describe.skipIf(!addonBuilt)('native Argon2id', () => {
  it('conforms to the test vectors', async () => {
    const { loadArgon2id } = await import('./argon2.js');
    const argon2id = await loadArgon2id();
    expect(await checkArgon2idConformance(argon2id)).toEqual([]);
  });

  it('reports which code path was compiled in', async () => {
    const { argon2BuildVariant } = await import('./argon2.js');
    expect(['opt', 'ref']).toContain(argon2BuildVariant());
  });

  it('derives a password key under the container’s parameters', async () => {
    const { loadArgon2id } = await import('./argon2.js');
    const argon2id = await loadArgon2id();
    expect(await deriveKpw(argon2id, new Uint8Array(16).fill(1), new Uint8Array(32).fill(2))).toHaveLength(32);
  }, 60_000);

  it('rejects malformed arguments rather than crashing the process', async () => {
    const { loadArgon2Addon } = await import('./argon2.js');
    const addon = loadArgon2Addon();
    expect(() => addon.argon2id('nope' as unknown as Uint8Array, new Uint8Array(16), 32, 1, 1, 32)).toThrow(
      /must be Uint8Array/,
    );
    await expect(addon.argon2id(new Uint8Array(8), new Uint8Array(0), 32, 1, 1, 32)).rejects.toThrow();
  });

  it('does not block the event loop while deriving', async () => {
    const { loadArgon2id } = await import('./argon2.js');
    const argon2id = await loadArgon2id();
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    await argon2id(new Uint8Array(16).fill(1), new Uint8Array(16).fill(2), {
      m: 64 * 1024,
      t: 3,
      p: 4,
      dkLen: 32,
    });
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0);
  }, 30_000);
});
