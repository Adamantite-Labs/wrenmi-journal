import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertAddonCurrent } from './addon-version.js';

export interface PageLockStatus {
  readonly supported: boolean;
  readonly locked: boolean;
  readonly errno: number;
  readonly failedCall: string | null;
}

interface SecureMemAddon {
  lockPages(bytes: Uint8Array): PageLockStatus;
  unlockPages(bytes: Uint8Array): PageLockStatus;
}

const require = createRequire(import.meta.url);
let addon: SecureMemAddon | undefined;

function loadAddon(): SecureMemAddon {
  if (addon !== undefined) return addon;
  const path = join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    'build',
    'Release',
    'wrenmi_vfs.node',
  );
  let loaded: SecureMemAddon;
  try {
    loaded = require(path) as SecureMemAddon;
  } catch (error) {
    throw new Error(
      `container VFS addon not found at ${path}. ` +
        'Run: npm run fetch:native && npm run build:addon -w @wrenmi/container',
      { cause: error },
    );
  }
  assertAddonCurrent(loaded, path);
  addon = loaded;
  return addon;
}

export function lockPages(bytes: Uint8Array): PageLockStatus {
  return loadAddon().lockPages(bytes);
}

export function unlockPages(bytes: Uint8Array): PageLockStatus {
  return loadAddon().unlockPages(bytes);
}

export function tryLockPages(bytes: Uint8Array): PageLockStatus {
  try {
    return lockPages(bytes);
  } catch {
    return { supported: false, locked: false, errno: 0, failedCall: 'addon' };
  }
}

export function tryUnlockPages(bytes: Uint8Array): PageLockStatus {
  try {
    return unlockPages(bytes);
  } catch {
    return { supported: false, locked: false, errno: 0, failedCall: 'addon' };
  }
}
