import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { randomFillSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createContainer } from './create.js';
import { ReplaceInUseError } from './filesystem.js';
import { growContainer } from './grow.js';
import { acquireContainerLock } from './lock.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', 'build', 'Release', 'wrenmi_vfs.node'));
const asked = process.env['WRENMI_EXFAT'];
const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

describe.skipIf(asked === undefined || process.platform !== 'win32' || !addonBuilt)(
  'growing a container on an exFAT or FAT drive under Windows',
  () => {
    let workspace = '';
    let file = '';

    beforeAll(() => {
      const letter = parse(asked ?? '').root.slice(0, 1);
      const format = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Volume -DriveLetter ${letter}).FileSystemType`], {
        encoding: 'utf8',
      }).trim();
      if (!/^(exFAT|FAT|FAT32)$/i.test(format)) throw new Error(`WRENMI_EXFAT is on ${format}, not exFAT or FAT`);
      workspace = mkdtempSync(join(asked ?? '', 'grow-exfat-'));
    });
    afterAll(() => {
      if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
    });

    const fresh = (): Uint8Array => {
      const bytes = createContainer(random, { regionBytes: 512 * 1024 }).bytes;
      file = join(workspace, 'container');
      writeFileSync(file, bytes);
      return bytes;
    };

    it('is refused with the lock held through the commit, the original untouched: the defect', async () => {
      const original = fresh();
      const lock = acquireContainerLock(file);
      expect(lock).not.toBeNull();
      try {
        await expect(growContainer(file, { randomBytes: random })).rejects.toBeInstanceOf(ReplaceInUseError);
      } finally {
        lock?.release();
      }
      expect(Buffer.compare(readFileSync(file), original)).toBe(0);
      expect(readdirSync(workspace)).toEqual(['container']);
    });

    it('grows when the lock is let go for the commit', async () => {
      const original = fresh();
      const lock = acquireContainerLock(file);
      expect(lock).not.toBeNull();
      let released = false;
      try {
        await growContainer(file, {
          randomBytes: random,
          release: () => {
            released = true;
            lock?.release();
          },
        });
      } finally {
        lock?.release();
      }
      expect(released, 'the commit never asked for the lock: is this folder on exFAT or FAT?').toBe(true);
      expect(statSync(file).size).toBeGreaterThan(original.length);
      expect(readdirSync(workspace)).toEqual(['container']);
    });

    it('is refused, the original untouched, when another program still holds the container open', async () => {
      const original = fresh();
      const lock = acquireContainerLock(file);
      const other = await open(file, 'r');
      try {
        await expect(
          growContainer(file, { randomBytes: random, release: () => lock?.release() }),
        ).rejects.toBeInstanceOf(ReplaceInUseError);
      } finally {
        await other.close();
        lock?.release();
      }
      expect(Buffer.compare(readFileSync(file), original)).toBe(0);
      expect(readdirSync(workspace)).toEqual(['container']);
    });
  },
);
