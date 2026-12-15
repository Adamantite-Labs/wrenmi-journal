import { createHash, randomFillSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { SLOT_COUNT } from '@wrenmi/core';

const reported = vi.hoisted(() => ({ type: 0x4d44 }));

vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof import('node:fs/promises')>()),
  statfs: async () => ({ type: reported.type, bavail: 2 ** 40, bsize: 4096 }),
}));

const { createContainer } = await import('./create.js');
const { QUANTUM_BYTES } = await import('./geometry.js');
const { FileTooLargeError, growContainer } = await import('./grow.js');
const { FAT32_FILE_LIMIT_BYTES } = await import('./filesystem.js');

const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

describe.skipIf(process.platform !== 'linux')('growing a container on a FAT32 drive', () => {
  let workspace = '';

  beforeAll(() => {
    const scratch = join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'grow-fat32-'));
  });

  afterAll(() => {
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('refuses a growth past 4 GiB before writing anything, though the drive has room', async () => {
    reported.type = 0x4d44;
    const file = join(workspace, 'container');
    writeFileSync(file, createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 5 }).bytes);
    const before = digest(readFileSync(file));

    const steps = Math.ceil(FAT32_FILE_LIMIT_BYTES / (SLOT_COUNT * QUANTUM_BYTES)) + 1;
    const refusal = growContainer(file, { steps, randomBytes: random });
    await expect(refusal).rejects.toBeInstanceOf(FileTooLargeError);
    await expect(refusal).rejects.toMatchObject({ limitBytes: FAT32_FILE_LIMIT_BYTES });

    expect(digest(readFileSync(file)), 'a refused resize still touched the container').toBe(before);
    expect(readdirSync(workspace)).toEqual(['container']);
    rmSync(file);
  });

  it('lets the same growth through on a drive without the limit', async () => {
    reported.type = 0xef53;
    const file = join(workspace, 'container');
    writeFileSync(file, createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 5 }).bytes);
    const size = statSync(file).size;
    await growContainer(file, { steps: 1, randomBytes: random });
    expect(statSync(file).size).toBeGreaterThan(size);
    rmSync(file);
  });
});
