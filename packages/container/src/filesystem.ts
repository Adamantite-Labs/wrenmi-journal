import type { FileHandle } from 'node:fs/promises';
import { rename } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertAddonCurrent } from './addon-version.js';

export const FAT32_FILE_LIMIT_BYTES = 2 ** 32 - 1;

export function fileLimitFor(type: number | bigint, platform: NodeJS.Platform): number | null {
  if (platform !== 'linux') return null;
  return Number(type) === 0x4d44 ? FAT32_FILE_LIMIT_BYTES : null;
}

interface NoCowAddon {
  noCowSet(fd: number): 'set' | 'unsupported' | 'failed';
  noCowGet(fd: number): number;
  renameReplace(from: string, to: string): 'done' | 'unsupported';
}

const requireAddon = createRequire(import.meta.url);
let noCow: NoCowAddon | null | undefined;

function noCowAddon(): NoCowAddon | null {
  if (noCow !== undefined) return noCow;
  const path = join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'Release', 'wrenmi_vfs.node');
  let loaded: NoCowAddon;
  try {
    loaded = requireAddon(path) as NoCowAddon;
  } catch {
    noCow = null;
    return noCow;
  }
  assertAddonCurrent(loaded, path);
  noCow = loaded;
  return noCow;
}

export function keepWritesInPlace(file: FileHandle): 'set' | 'unsupported' | 'failed' {
  return noCowAddon()?.noCowSet(file.fd) ?? 'unsupported';
}

export function writesInPlace(file: FileHandle): boolean | null {
  const got = noCowAddon()?.noCowGet(file.fd) ?? -1;
  return got < 0 ? null : got === 1;
}

export async function replaceFile(from: string, to: string, release?: () => void): Promise<void> {
  if (process.platform !== 'win32') {
    await rename(from, to);
    return;
  }
  const addon = noCowAddon();
  if (addon !== null && addon.renameReplace(from, to) === 'done') return;
  release?.();
  try {
    await rename(from, to);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') throw new ReplaceInUseError(error);
    throw error;
  }
}

export class ReplaceInUseError extends Error {
  constructor(cause: unknown) {
    super('this drive’s format cannot replace a file another program has open', { cause });
    this.name = 'ReplaceInUseError';
  }
}
