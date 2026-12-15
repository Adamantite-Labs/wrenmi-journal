import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const reported = vi.hoisted(() => ({ type: 0x4d44 }));

vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof import('node:fs/promises')>()),
  statfs: async () => ({ type: reported.type, bavail: 1_000_000_000, bsize: 4096 }),
}));

const { buildRoutes } = await import('./routes.js');
const { FAT32_FILE_LIMIT_BYTES, fileLimitFor } = await import('@wrenmi/container');
const { VaultSessionManager } = await import('./vault-session.js');

const MB = 1024 * 1024;
const GB = 1024 * MB;

describe('fileLimitFor', () => {
  it('knows FAT on Linux, by the kernel’s own number for it', () => {
    expect(fileLimitFor(0x4d44, 'linux')).toBe(2 ** 32 - 1);
    expect(fileLimitFor(BigInt(0x4d44), 'linux')).toBe(2 ** 32 - 1);
  });

  it('says nothing of a filesystem without the limit', () => {
    expect(fileLimitFor(0xef53, 'linux')).toBeNull();
    expect(fileLimitFor(0x2011bab0, 'linux')).toBeNull();
  });

  it('says nothing where the number cannot be trusted, rather than guessing', () => {
    expect(fileLimitFor(0x4d44, 'darwin')).toBeNull();
    expect(fileLimitFor(0x4d44, 'win32')).toBeNull();
  });
});

describe.skipIf(process.platform !== 'linux')('the destination check on a FAT32 drive', () => {
  const router = buildRoutes(new VaultSessionManager((() => new Uint8Array(32)) as never));
  let folder = '';

  beforeAll(() => {
    const scratch = join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    folder = mkdtempSync(join(scratch, 'fat32-'));
  });

  afterAll(() => {
    if (folder !== '') rmSync(folder, { recursive: true, force: true });
  });

  const check = async (body: Record<string, unknown>) => {
    const matched = router.match('POST', '/vault/destination-check')!;
    return (await matched.route.handler({
      method: 'POST',
      path: '/vault/destination-check',
      params: matched.params,
      query: new URLSearchParams(),
      headers: {},
      body: { path: join(folder, 'notes'), ...body },
    })) as { body: { verdict: string; neededBytes: number; fileLimitBytes?: number | null } };
  };

  it('refuses the Archive preset, which can never fit, before a byte is written', async () => {
    reported.type = 0x4d44;
    const reply = await check({ containerBytes: 4 * GB });
    expect(reply.body.verdict).toBe('too-large');
    expect(reply.body.fileLimitBytes).toBe(FAT32_FILE_LIMIT_BYTES);
  });

  it('budgets for the jitter: a size that could land over the limit is refused', async () => {
    reported.type = 0x4d44;
    expect((await check({ containerBytes: Math.floor(3.9 * GB) })).body.verdict).toBe('too-large');
    expect((await check({ containerBytes: 3 * GB })).body.verdict).toBe('ok');
  });

  it('applies to a backup copy too, which is one file as long as the container', async () => {
    reported.type = 0x4d44;
    expect((await check({ containerBytes: 5 * GB, kind: 'file' })).body.verdict).toBe('too-large');
  });

  it('leaves a readable export alone, whose files are each far smaller than the whole', async () => {
    reported.type = 0x4d44;
    mkdirSync(join(folder, 'export'));
    const reply = await check({ path: join(folder, 'export'), containerBytes: 5 * GB, kind: 'folder' });
    expect(reply.body.verdict).toBe('ok');
  });

  it('lets the same size through on a drive without the limit', async () => {
    reported.type = 0xef53;
    const reply = await check({ containerBytes: 8 * GB });
    expect(reply.body.verdict).toBe('ok');
    expect(reply.body.fileLimitBytes ?? null).toBeNull();
  });
});
